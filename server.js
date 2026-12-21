import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
// Límite ampliado a 25mb para recibir pantallazos HD de Bwin sin errores
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// =========================================================================
// PARÁMETROS DE ESTRATEGIA (FÚTBOL + HOCKEY MUNDIAL | DOBLE OPORTUNIDAD 12)
// =========================================================================
const CONFIG_ESTRATEGIA = {
  deportesPermitidos: ['futbol', 'hockey_sobre_hielo'],
  mercadoUnico: '12', // Doble Oportunidad 12 (local o visitante, sin empate)
  topMaximoMixto: 3, // Top 3 jugadas combinadas fútbol/hockey
  umbralMinimoConfianza: 80, // Corte duro: < 80% se descarta y no se consulta/apuesta
  ventanaPreviaHoras: 3, // Partidos en curso o hasta 3 horas antes del inicio
  hockeyReconsultaMinutos: 60, // Regla de oro: validar porteros/alineaciones 1h antes
  exigirAsimetriaExtrema: true, // Archi-favoritos vs coleros / mala racha
  minimoFuentesCruce: 2
};

// Fuentes estadísticas priorizadas para auditoría (sin inventar datos)
const FUENTES_ESTADISTICAS = {
  futbol: {
    principal: ['sofascore.com', 'flashscore.es', 'soccerway.com', 'footystats.org'],
    avanzadas: ['fotmob.com', 'fbref.com', 'understat.com', 'whoscored.com', 'transfermarkt.com']
  },
  hockey: {
    nhl: ['nhl.com', 'naturalstattrick.com', 'moneypuck.com', 'hockey-reference.com'],
    confirmacionPorteros1h: ['dailyfaceoff.com'],
    ligasMundiales: ['eliteprospects.com', 'flashscore.es', 'sofascore.com']
  }
};

// Caché en memoria (30 minutos)
const CACHE_TTL_MS = 30 * 60 * 1000;
const cachePronosticos = new Map();

// Estado del reloj / latido cada 10 segundos
const INTERVALO_LATIDO_MS = 10 * 1000;
let totalLatidos = 0;
let ultimoLatido = null;

function obtenerDeCache(clave) {
  const entrada = cachePronosticos.get(clave);
  if (!entrada) return null;
  if (Date.now() > entrada.expira) {
    cachePronosticos.delete(clave);
    return null;
  }
  return entrada.valor;
}

function guardarEnCache(clave, valor) {
  if (!valor || typeof valor !== 'string' || valor.includes('[object Object]')) return;
  cachePronosticos.set(clave, {
    valor,
    expira: Date.now() + CACHE_TTL_MS
  });
}

// Fecha y hora actual en Colombia (America/Bogota)
function obtenerFechaHoraColombia() {
  try {
    return new Intl.DateTimeFormat('es-CO', {
      timeZone: 'America/Bogota',
      dateStyle: 'full',
      timeStyle: 'short'
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString();
  }
}

// Extrae texto real sin caer en "[object Object]" aunque venga anidado desde APK o AutoResponder
function extraerTexto(valor, profundidad = 0) {
  if (valor === null || valor === undefined || profundidad > 4) return '';
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (limpio === '[object Object]' || limpio.startsWith('data:image/') || limpio.length > 4000) {
      return '';
    }
    return limpio;
  }
  if (typeof valor === 'number' || typeof valor === 'boolean') {
    return String(valor);
  }
  if (Array.isArray(valor)) {
    for (const item of valor) {
      const encontrado = extraerTexto(item, profundidad + 1);
      if (encontrado) return encontrado;
    }
    return '';
  }
  if (typeof valor === 'object') {
    const camposPrioritarios = [
      'message', 'mensaje', 'consulta', 'text', 'texto',
      'prompt', 'query', 'q', 'partido', 'evento', 'content', 'body', 'data'
    ];
    for (const campo of camposPrioritarios) {
      if (campo in valor) {
        const encontrado = extraerTexto(valor[campo], profundidad + 1);
        if (encontrado) return encontrado;
      }
    }
    for (const val of Object.values(valor)) {
      const encontrado = extraerTexto(val, profundidad + 1);
      if (encontrado) return encontrado;
    }
  }
  return '';
}

// Extrae imagen Base64 desde cualquier campo enviado por la APK o AutoResponder
function extraerImagenBase64(valor, profundidad = 0) {
  if (!valor || profundidad > 4) return null;

  if (typeof valor === 'string') {
    const limpio = valor.trim();
    const matchDataUrl = limpio.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
    if (matchDataUrl) {
      return {
        mimeType: matchDataUrl[1],
        data: matchDataUrl[2].replace(/\s+/g, '')
      };
    }
    if (limpio.length > 500 && /^[A-Za-z0-9+/=\r\n]+$/.test(limpio)) {
      return {
        mimeType: 'image/jpeg',
        data: limpio.replace(/\s+/g, '')
      };
    }
    return null;
  }

  if (Array.isArray(valor)) {
    for (const item of valor) {
      const encontrada = extraerImagenBase64(item, profundidad + 1);
      if (encontrada) return encontrada;
    }
    return null;
  }

  if (typeof valor === 'object') {
    const camposImagen = [
      'imagenBase64', 'imageBase64', 'image', 'imagen',
      'foto', 'photo', 'media', 'file', 'attachment', 'screenshot', 'captura'
    ];
    for (const campo of camposImagen) {
      if (campo in valor) {
        const encontrada = extraerImagenBase64(valor[campo], profundidad + 1);
        if (encontrada) return encontrada;
      }
    }
    for (const val of Object.values(valor)) {
      const encontrada = extraerImagenBase64(val, profundidad + 1);
      if (encontrada) return encontrada;
    }
  }

  return null;
}

// Rotación de llaves OPENROUTER_API_KEY configuradas en Render
function obtenerOpenRouterKeys() {
  const keys = [
    process.env.OPENROUTER_API_KEY,
    process.env.OPENROUTER_API_KEY_1,
    process.env.OPENROUTER_API_KEY_2,
    process.env.OPENROUTER_API_KEY_3
  ].filter(Boolean);
  return [...new Set(keys)];
}

// Llaves directas de Google Gemini API (GEMINI_API_KEY) configuradas en Render
function obtenerGeminiApiKeys() {
  const keys = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY
  ].filter(Boolean);
  return [...new Set(keys)];
}

// Modelo Gemini principal (3.5 Flash) + respaldo compatible en v1beta
const MODELO_GEMINI_FLASH = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const MODELOS_GEMINI_FALLBACK = [
  MODELO_GEMINI_FLASH,
  'gemini-2.5-flash',
  'gemini-2.0-flash'
];

// Modelos multimodales en OpenRouter con respaldo en cascada
const MODELOS_OPENROUTER = [
  process.env.OPENROUTER_MODEL,
  `google/${MODELO_GEMINI_FLASH}`,
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
  'qwen/qwen2.5-vl-72b-instruct:free'
].filter(Boolean);

// =========================================================================
// CANDADOS DE NEGOCIO: CORTE 80%, ANCLAJE A CAPTURA Y REGLA HOCKEY 1H
// =========================================================================
function validarCorteMinimo80(textoRespuesta) {
  if (!textoRespuesta || typeof textoRespuesta !== 'string') {
    return {
      aprobado: false,
      texto: `⛔ Descartado por umbral (< ${CONFIG_ESTRATEGIA.umbralMinimoConfianza}%): sin jugadas válidas en Doble Oportunidad 12.`
    };
  }

  const porcentajes = [...textoRespuesta.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g)]
    .map(m => Number(m[1].replace(',', '.')))
    .filter(n => Number.isFinite(n) && n >= 0 && n <= 100);

  const hayCandidatoValido = porcentajes.some(p => p >= CONFIG_ESTRATEGIA.umbralMinimoConfianza);
  if (!hayCandidatoValido) {
    return {
      aprobado: false,
      texto: `⛔ Descartado por filtro (< ${CONFIG_ESTRATEGIA.umbralMinimoConfianza}%): no hay asimetría suficiente para Doble Oportunidad 12 (riesgo alto de empate/partido trabado). No consultar ni entrar.`
    };
  }

  return { aprobado: true, texto: textoRespuesta };
}

function validarAnclajeCaptura(textoRespuesta, textoUsuario = '') {
  if (!textoRespuesta || typeof textoRespuesta !== 'string') return false;
  const tokens = textoUsuario
    .toLowerCase()
    .split(/[^a-z0-9áéíóúñ]+/)
    .filter(t => t.length >= 4);
  if (tokens.length === 0) return true;
  const lower = textoRespuesta.toLowerCase();
  return tokens.some(t => lower.includes(t));
}

function evaluarCandadoHockey(minutosParaInicio = null) {
  if (typeof minutosParaInicio !== 'number' || Number.isNaN(minutosParaInicio)) {
    return {
      estado: 'REVISAR_1H',
      bloqueado: false,
      nota: 'Hockey: reconsultar obligatoriamente 1 hora antes del puck drop (porteros y alineaciones).'
    };
  }
  if (minutosParaInicio > CONFIG_ESTRATEGIA.hockeyReconsultaMinutos) {
    return {
      estado: 'PENDIENTE_1H',
      bloqueado: true,
      nota: `Hockey: faltan ${minutosParaInicio} min. Reconsultar 1 hora antes para confirmar porteros titulares.`
    };
  }
  return {
    estado: 'VENTANA_1H_OK',
    bloqueado: false,
    nota: 'Hockey: dentro de la ventana de 1 hora previa al inicio.'
  };
}

// Respaldo directo a la API oficial de Gemini
async function consultarGeminiDirecto({ systemInstruction, promptTexto, imagenObj = null, temperature = 0.0, maxTokens = 2200 }) {
  const geminiKeys = obtenerGeminiApiKeys();
  if (geminiKeys.length === 0) return null;

  const parts = [{ text: promptTexto }];
  if (imagenObj && imagenObj.data) {
    parts.push({
      inline_data: {
        mime_type: imagenObj.mimeType || 'image/jpeg',
        data: imagenObj.data
      }
    });
  }

  for (const apiKey of geminiKeys) {
    for (const modelo of [...new Set(MODELOS_GEMINI_FALLBACK)]) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: systemInstruction }] },
            contents: [{ role: 'user', parts }],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens
            }
          })
        });

        const data = await response.json();
        if (!response.ok) {
          console.warn(`Gemini API directa (${modelo}) error ${response.status}:`, data?.error?.message || '');
          continue;
        }

        const texto = data?.candidates?.[0]?.content?.parts
          ?.map(p => p?.text || '')
          .join('\n')
          .trim();

        if (texto) return texto;
      } catch (err) {
        console.warn(`Error de red en Gemini API directa (${modelo}):`, err.message);
      }
    }
  }

  return null;
}

// =========================================================================
// AGENTE AUTÓNOMO BWIN — TOP 3 MIXTO FÚTBOL/HOCKEY (12 | >=80% | 3H | 1H HOCKEY)
// =========================================================================
async function ejecutarAgenteDeportivoBwin({ textoUsuario = '', imagenObj = null, minutosHockey = null }) {
  if (!imagenObj || !imagenObj.data) {
    return {
      aprobado: false,
      texto: '📸 Envíame primero el **pantallazo de Bwin** con fútbol o hockey sobre hielo (ventana de hasta 3 horas antes del inicio) para filtrar el **Top 3 mixto en Doble Oportunidad 12 (mínimo 80%)**.'
    };
  }

  const apiKeys = obtenerOpenRouterKeys();
  const geminiKeys = obtenerGeminiApiKeys();

  if (apiKeys.length === 0 && geminiKeys.length === 0) {
    const err = new Error('Falta configurar OPENROUTER_API_KEY o GEMINI_API_KEY en las variables de entorno de Render.');
    err.statusCode = 500;
    throw err;
  }

  const ahora = new Date();
  const limiteTresHoras = new Date(ahora.getTime() + CONFIG_ESTRATEGIA.ventanaPreviaHoras * 60 * 60 * 1000);
  const alertaHockeyUnaHora = new Date(ahora.getTime() + CONFIG_ESTRATEGIA.hockeyReconsultaMinutos * 60 * 1000);

  const fechaHoyColombia = ahora.toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const opcionesHora = {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  };

  const horaActualCol = ahora.toLocaleTimeString('es-CO', opcionesHora);
  const limite3hCol = limiteTresHoras.toLocaleTimeString('es-CO', opcionesHora);
  const corteHockey1hCol = alertaHockeyUnaHora.toLocaleTimeString('es-CO', opcionesHora);
  const estadoHockey = evaluarCandadoHockey(minutosHockey);

  const systemInstruction = `
Eres un AGENTE AUTÓNOMO ESPECIALIZADO EXCLUSIVAMENTE EN **FÚTBOL** Y **HOCKEY SOBRE HIELO** (todas las ligas mundiales) para la parrilla de **Bwin**.

PARÁMETROS OBLIGATORIOS DE BÚSQUEDA Y FILTRADO:
- **Mercado único:** Doble Oportunidad **12** (gana local o visitante, sin empate en tiempo reglamentario).
- **Salida máxima:** **Top 3 jugadas mixtas** (combinables libremente entre fútbol y hockey según convicción).
- **Corte duro de confianza:** Mínimo **80%** (rango 80%–95%). Si ningún cruce alcanza 80%, NO recomiendes jugadas de relleno ni duelos parejos de media tabla.
- **Asimetría extrema:** Prioriza archi-favoritos (portero, defensa, mediocampo y delantera sólidos) contra equipos en la parte baja o mala racha.
- **Ventana horaria (Colombia):** Hora actual ${horaActualCol} (${fechaHoyColombia}). Prioriza partidos en juego o dentro de las **3 horas previas** al inicio (hasta ${limite3hCol}).
- **Regla de oro del hockey:** Exige reconsultar **1 hora antes** del inicio (referencia ${corteHockey1hCol}) para confirmar porteros titulares y alineaciones. Estado actual: ${estadoHockey.nota}
- **Anti-alucinación:** Usa SOLO equipos, ligas y cuotas legibles en la captura de Bwin. Si no se lee un dato, marca "NO LEGIBLE EN CAPTURA".

FUENTES PRIORIZADAS PARA AUDITAR (cruzar mínimo ${CONFIG_ESTRATEGIA.minimoFuentesCruce} fuentes):
- Fútbol: ${[...FUENTES_ESTADISTICAS.futbol.principal, ...FUENTES_ESTADISTICAS.futbol.avanzadas].join(', ')}.
- Hockey NHL: ${FUENTES_ESTADISTICAS.hockey.nhl.join(', ')} | Porteros 1h: ${FUENTES_ESTADISTICAS.hockey.confirmacionPorteros1h.join(', ')}.
- Hockey mundial: ${FUENTES_ESTADISTICAS.hockey.ligasMundiales.join(', ')}.
`;

  const promptUsuario =
    textoUsuario.trim() ||
    `Audita SOLO los partidos de fútbol y hockey sobre hielo visibles en esta captura de Bwin para hoy ${fechaHoyColombia} (${horaActualCol} a ${limite3hCol}). Entrega el Top 3 mixto en Doble Oportunidad 12 (>= 80%), con asimetría extrema y regla de hockey 1h antes.`;

  const dataUrlImagen = `data:${imagenObj.mimeType || 'image/jpeg'};base64,${imagenObj.data}`;
  const mensajes = [
    { role: 'system', content: systemInstruction },
    {
      role: 'user',
      content: [
        { type: 'text', text: promptUsuario },
        { type: 'image_url', image_url: { url: dataUrlImagen } }
      ]
    }
  ];

  let textoBruto = null;

  // 1) Principal: Gemini API directa
  textoBruto = await consultarGeminiDirecto({
    systemInstruction,
    promptTexto: promptUsuario,
    imagenObj,
    temperature: 0.0,
    maxTokens: 2500
  });

  // 2) Alternativa: OpenRouter en cascada
  if (!textoBruto) {
    let ultimoError = null;
    for (const apiKey of apiKeys) {
      for (const modelo of [...new Set(MODELOS_OPENROUTER)]) {
        try {
          const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
              'HTTP-Referer': process.env.APP_URL || 'https://onrender.com',
              'X-Title': 'Agente Bwin Futbol Hockey 12 Top3'
            },
            body: JSON.stringify({
              model: modelo,
              messages: mensajes,
              temperature: 0.0,
              max_tokens: 2500,
              plugins: [{ id: 'web', max_results: 5 }]
            })
          });

          const data = await response.json();
          if (!response.ok) {
            ultimoError = new Error(data?.error?.message || `Error OpenRouter HTTP ${response.status}`);
            continue;
          }

          const msg = data?.choices?.[0]?.message;
          const texto = typeof msg?.content === 'string'
            ? msg.content.trim()
            : Array.isArray(msg?.content)
              ? msg.content.filter(p => p?.type === 'text').map(p => p.text).join('\n').trim()
              : '';

          if (texto) {
            textoBruto = texto;
            break;
          }
        } catch (err) {
          ultimoError = err;
        }
      }
      if (textoBruto) break;
    }

    if (!textoBruto) {
      throw ultimoError || new Error('No se pudo procesar el pantallazo en Gemini API ni en OpenRouter.');
    }
  }

  const validacion = validarCorteMinimo80(textoBruto);
  const anclado = validarAnclajeCaptura(validacion.texto, textoUsuario);
  const textoFinal = anclado
    ? validacion.texto
    : `⚠️ Alerta de anclaje: la respuesta no coincidió con los términos enviados. ${validacion.texto}`;

  return {
    aprobado: validacion.aprobado && anclado,
    hockeyEstado: estadoHockey,
    texto: textoFinal
  };
}

// =========================================================================
// REVISIÓN CON GEMINI AI — FÚTBOL / HOCKEY MUNDIAL + DOBLE OPORTUNIDAD 12
// =========================================================================
async function ejecutarRevisionGeminiAI({ modo = 'jugada', textoUsuario = '', imagenObj = null }) {
  const apiKeys = obtenerOpenRouterKeys();
  const geminiKeys = obtenerGeminiApiKeys();

  if (apiKeys.length === 0 && geminiKeys.length === 0) {
    const err = new Error('Falta configurar OPENROUTER_API_KEY o GEMINI_API_KEY en las variables de entorno de Render.');
    err.statusCode = 500;
    throw err;
  }

  const esEstadisticas = modo === 'estadisticas';
  const fechaHoyColombia = obtenerFechaHoraColombia();

  const systemInstruction = esEstadisticas
    ? `Eres el analista de estadísticas con ${MODELO_GEMINI_FLASH} para fútbol y hockey mundial (Doble Oportunidad 12, >= 80%, ${fechaHoyColombia}). Cruza ${FUENTES_ESTADISTICAS.futbol.principal.join(', ')} y ${FUENTES_ESTADISTICAS.hockey.nhl.join(', ')} / ${FUENTES_ESTADISTICAS.hockey.confirmacionPorteros1h.join(', ')}. No inventes datos.`
    : `Eres el revisor previo con ${MODELO_GEMINI_FLASH} para fútbol y hockey mundial (Doble Oportunidad 12, >= 80%, ${fechaHoyColombia}). Valida asimetría extrema, ventana de 3 horas y regla de hockey 1h antes.`;

  const promptTexto =
    textoUsuario.trim() ||
    (esEstadisticas
      ? 'Revisa estadísticas y asimetría para Doble Oportunidad 12 (>= 80%).'
      : 'Revisa esta selección en Doble Oportunidad 12 antes del Top 3 mixto.');

  const respuestaGemini = await consultarGeminiDirecto({
    systemInstruction,
    promptTexto,
    imagenObj,
    temperature: 0.1,
    maxTokens: 1800
  });
  if (respuestaGemini) return respuestaGemini;

  const contenidoUsuario = [{ type: 'text', text: promptTexto }];
  if (imagenObj && imagenObj.data) {
    contenidoUsuario.push({
      type: 'image_url',
      image_url: { url: `data:${imagenObj.mimeType || 'image/jpeg'};base64,${imagenObj.data}` }
    });
  }

  let ultimoError = null;
  for (const apiKey of apiKeys) {
    for (const modelo of [...new Set(MODELOS_OPENROUTER)]) {
      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'HTTP-Referer': process.env.APP_URL || 'https://onrender.com',
            'X-Title': 'Revisor Gemini AI 12'
          },
          body: JSON.stringify({
            model: modelo,
            messages: [
              { role: 'system', content: systemInstruction },
              { role: 'user', content: contenidoUsuario }
            ],
            temperature: 0.1,
            max_tokens: 1800
          })
        });

        const data = await response.json();
        if (!response.ok) {
          ultimoError = new Error(data?.error?.message || `Error OpenRouter HTTP ${response.status}`);
          continue;
        }

        const msg = data?.choices?.[0]?.message;
        const texto = typeof msg?.content === 'string'
          ? msg.content.trim()
          : Array.isArray(msg?.content)
            ? msg.content.filter(p => p?.type === 'text').map(p => p.text).join('\n').trim()
            : '';

        if (texto) return texto;
      } catch (err) {
        ultimoError = err;
      }
    }
  }

  throw ultimoError || new Error('No se pudo completar la revisión con Gemini AI.');
}

async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const deporte = extraerTexto(body.deporte || query.deporte);
    const partido = extraerTexto(body.partido || body.evento || query.partido || query.evento);
    const minutosRaw = body.minutosParaInicio ?? body.minutosHockey ?? query.minutosHockey;
    const minutosHockey = minutosRaw !== undefined && minutosRaw !== null && minutosRaw !== ''
      ? Number(minutosRaw)
      : null;

    let consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.query ||
      query.consulta || query.mensaje || query.message || query.prompt || query.text || query.q
    );
    if (!consulta) consulta = extraerTexto(body) || extraerTexto(query);

    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    let claveCache = null;
    if (imagenObj && imagenObj.data) {
      const huellaImagen = `${imagenObj.data.length}_${imagenObj.data.slice(0, 80)}_${imagenObj.data.slice(-80)}`;
      claveCache = JSON.stringify({
        estrategia: CONFIG_ESTRATEGIA,
        huellaImagen,
        texto: `${deporte} ${partido} ${consulta}`.trim().toLowerCase()
      });

      const enCache = obtenerDeCache(claveCache);
      if (enCache) {
        return res.status(200).json({
          ok: true,
          cached: true,
          agenteBwin: true,
          config: CONFIG_ESTRATEGIA,
          proveedor: 'gemini+openrouter',
          horaColombia,
          respuesta: enCache,
          text: enCache,
          result: enCache,
          replies: [{ message: enCache }]
        });
      }
    }

    const resultado = await ejecutarAgenteDeportivoBwin({
      textoUsuario: `${deporte} ${partido} ${consulta}`.trim(),
      imagenObj,
      minutosHockey
    });

    if (claveCache && resultado.aprobado) {
      guardarEnCache(claveCache, resultado.texto);
    }

    return res.status(200).json({
      ok: true,
      cached: false,
      aprobado: resultado.aprobado,
      descartadoPorUmbral: !resultado.aprobado,
      hockeyEstado: resultado.hockeyEstado,
      config: CONFIG_ESTRATEGIA,
      proveedor: 'gemini+openrouter',
      horaColombia,
      respuesta: resultado.texto,
      text: resultado.texto,
      result: resultado.texto,
      replies: [{ message: resultado.texto }]
    });
  } catch (err) {
    console.error('Error en pronóstico Gemini/OpenRouter:', err);
    const status = err?.statusCode || (String(err?.message || '').includes('429') ? 429 : 500);
    return res.status(status).json({
      ok: false,
      error: status === 429
        ? 'Límite de cuota alcanzado (429). Intenta nuevamente en unos segundos.'
        : 'Error interno al procesar el pronóstico.',
      detalle: err?.message || String(err)
    });
  }
}

app.post('/api/gemini-revisar', async (req, res) => {
  try {
    const body = req.body || {};
    const modoRaw = extraerTexto(body.modo || body.mode || req.query?.modo).toLowerCase();
    const modo = modoRaw === 'estadisticas' ? 'estadisticas' : 'jugada';
    const consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.jugada
    );
    const imagenObj = extraerImagenBase64(body);

    const revision = await ejecutarRevisionGeminiAI({ modo, textoUsuario: consulta, imagenObj });
    return res.status(200).json({
      ok: true,
      modo,
      config: CONFIG_ESTRATEGIA,
      modelo: MODELO_GEMINI_FLASH,
      proveedor: 'gemini+openrouter',
      horaColombia: obtenerFechaHoraColombia(),
      respuesta: revision,
      text: revision,
      replies: [{ message: revision }]
    });
  } catch (err) {
    console.error('Error en /api/gemini-revisar:', err);
    const status = err?.statusCode || (String(err?.message || '').includes('429') ? 429 : 500);
    return res.status(status).json({
      ok: false,
      error: 'Error al ejecutar la revisión con Gemini AI.',
      detalle: err?.message || String(err)
    });
  }
});

app.get('/health', (req, res) => {
  return res.status(200).json({
    ok: true,
    estado: 'Servidor Fútbol + Hockey Mundial activo (Bwin 12 | Top 3 Mixto | >=80% | 3H)',
    config: CONFIG_ESTRATEGIA,
    fuentes: FUENTES_ESTADISTICAS,
    proveedor: 'gemini+openrouter',
    modeloGemini: MODELO_GEMINI_FLASH,
    modelosRespaldo: MODELOS_OPENROUTER,
    horaColombia: obtenerFechaHoraColombia(),
    cacheItems: cachePronosticos.size,
    latidos10s: {
      intervaloMs: INTERVALO_LATIDO_MS,
      totalLatidos,
      ultimoLatido
    }
  });
});

app.get('/clear-cache', (req, res) => {
  cachePronosticos.clear();
  return res.status(200).json({ ok: true, mensaje: 'Caché limpiada correctamente.' });
});

const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) app.use(express.static(publicDir));

const imagesDir = path.join(__dirname, 'images');
if (fs.existsSync(imagesDir)) app.use('/images', express.static(imagesDir));

app.get('/', (req, res) => {
  if (extraerTexto(req.query)) return procesarPronostico(req, res);
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) return res.sendFile(indexInPublic);
  if (fs.existsSync(indexInRoot)) return res.sendFile(indexInRoot);
  return res.status(200).send('Servidor Fútbol + Hockey Mundial activo (Bwin 12 | Top 3 Mixto | >=80%).');
});

app.post(/.*/, procesarPronostico);

app.get(/^\/api\/.*/, (req, res) => {
  if (extraerTexto(req.query)) return procesarPronostico(req, res);
  return res.status(200).json({ ok: true, mensaje: 'Endpoint listo para POST con pantallazo de Bwin.' });
});

app.use((req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) return res.sendFile(indexInPublic);
  if (fs.existsSync(indexInRoot)) return res.sendFile(indexInRoot);
  return res.status(200).send('Servidor Fútbol + Hockey Mundial activo (Bwin 12 | Top 3 Mixto | >=80%).');
});

app.listen(PORT, () => {
  console.log(`Servidor Fútbol + Hockey 12 activo en puerto ${PORT} | ${obtenerFechaHoraColombia()}`);
  const baseUrl = process.env.RENDER_EXTERNAL_URL || process.env.APP_URL || `http://127.0.0.1:${PORT}`;
  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/health`;

  setInterval(async () => {
    try {
      const resp = await fetch(healthUrl, { method: 'GET' });
      if (resp.ok) {
        totalLatidos += 1;
        ultimoLatido = obtenerFechaHoraColombia();
      }
    } catch (_) {
      // Ignora errores transitorios durante el arranque
    }
  }, INTERVALO_LATIDO_MS);
});
