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
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// =========================================================================
// PARÁMETROS DE ESTRATEGIA (HOCKEY 12 + DARDOS CHECKOUT MÁS ALTO + 180)
// =========================================================================
const CONFIG_ESTRATEGIA = {
  deportesPermitidos: ['hockey_sobre_hielo', 'dardos'],
  ligasHockeyPrioritarias: ['NHL', 'DEL', 'National League (Suiza)'],
  mercadoHockey: '12',
  mercadoDardos: 'Checkout más alto + 180',
  topeCheckoutDardos: 170,
  mercadosDobleOportunidad: ['1X', '2X', '12'],
  topMaximoMixto: 3,
  rangoConfianzaMin: 80,
  rangoConfianzaMax: 85,
  ventanaPreviaHoras: 3,
  hockeyReconsultaMinutos: 60,
  exigirAsimetriaExtrema: true,
  minimoFuentesCruce: 2,
  modoFlexibleSinBloqueo: true
};

const FUENTES_ESTADISTICAS = {
  hockey: {
    nhl: ['nhl.com', 'naturalstattrick.com', 'moneypuck.com', 'hockey-reference.com'],
    confirmacionPorteros1h: ['dailyfaceoff.com'],
    ligasMundiales: ['eliteprospects.com', 'flashscore.es', 'sofascore.com', '365scores.com']
  },
  dardos: {
    principal: ['dartscores.co.uk', 'live-darts.com/180iq', 'pdc.tv'],
    complementarias: ['flashscore.es', 'sofascore.com']
  }
};

const SYSTEM_PROMPT_HOCKEY_DARDOS = `
Eres un analista deportivo especializado en:
1. Hockey sobre hielo (NHL, DEL y National League de Suiza) en mercado 12 (sin empate).
2. Dardos (PDC) en mercado "Checkout más alto + 180" (tope reglamentario 170, volumen de 180s por leg y probabilidad estimada de NO ocurrencia).

Reglas de trabajo:
1. NO inventes marcadores exactos, cuotas ni números que no tengas; si falta un dato puntual (portero titular, baja confirmada, viaje, legs o muestra de dardos), márcalo como "NO VERIFICADO (CONTINUAR CON CONTEXTO)" y NO bloquees ni canceles el análisis.
2. En Hockey: apóyate en posición en tabla, dinámica reciente, rachas sin prórroga (OT/SO), back-to-back, viajes, porteros y lectura visible de la captura.
3. En Dardos: evalúa Checkout más alto (tope 170), 180s por leg, cierres 100+, porcentaje estimado de NO ocurrencia y advierte validar regla de empate/nulo o dead heat en la casa.
4. Usa el rango 80%–85% como referencia de selección; si un cruce queda fuera de esa banda, indícalo como nota de cautela sin dejar la pantalla vacía.
`.trim();

// Caché en memoria (30 minutos)
const CACHE_TTL_MS = 30 * 60 * 1000;
const cachePronosticos = new Map();

// Estado del reloj / latido cada 10 segundos
const INTERVALO_LATIDO_MS = 10 * 1000;
let totalLatidos = 0;
let ultimoLatido = null;

function normalizarDeporte(valor = '') {
  const limpio = String(valor || '').toLowerCase();
  if (limpio.includes('dard')) return 'Dardos';
  return 'Hockey sobre Hielo';
}

function resolverContextoDeporte(body = {}, query = {}) {
  const deporte = normalizarDeporte(body.deporte || query.deporte || body.consulta || '');
  const esDardos = deporte === 'Dardos';
  const mercado = esDardos ? CONFIG_ESTRATEGIA.mercadoDardos : CONFIG_ESTRATEGIA.mercadoHockey;
  const umbralDardos = esDardos ? extraerTexto(body.umbralDardos || query.umbralDardos) : '';
  const noOcurrenciaPct = esDardos ? extraerTexto(body.noOcurrenciaPct || query.noOcurrenciaPct) : '';
  const fuenteCruce = esDardos ? 'DartScores / 180iQ' : '365Scores';

  return {
    deporte,
    esDardos,
    mercado,
    umbralDardos,
    noOcurrenciaPct,
    fuenteCruce
  };
}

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

function extraerTexto(valor, profundidad = 0) {
  if (valor === null || valor === undefined || profundidad > 4) return '';
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    if (limpio === '[object Object]' || limpio.startsWith('data:image/') || limpio.length > 4000) {
      return '';
    }
    return limpio;
  }
  if (typeof valor === 'number' || typeof valor === 'boolean') return String(valor);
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

function extraerImagenBase64(valor, profundidad = 0) {
  if (!valor || profundidad > 4) return null;
  if (typeof valor === 'string') {
    const limpio = valor.trim();
    const matchDataUrl = limpio.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/s);
    if (matchDataUrl) {
      return { mimeType: matchDataUrl[1], data: matchDataUrl[2].replace(/\s+/g, '') };
    }
    if (limpio.length > 500 && /^[A-Za-z0-9+/=\r\n]+$/.test(limpio)) {
      return { mimeType: 'image/jpeg', data: limpio.replace(/\s+/g, '') };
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

function obtenerOpenRouterKeys() {
  const keys = [
    process.env.OPENROUTER_API_KEY,
    process.env.OPENROUTER_API_KEY_1,
    process.env.OPENROUTER_API_KEY_2,
    process.env.OPENROUTER_API_KEY_3
  ].filter(Boolean);
  return [...new Set(keys)];
}

function obtenerGeminiApiKeys() {
  const keys = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY
  ].filter(Boolean);
  return [...new Set(keys)];
}

const MODELO_GEMINI_FLASH = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const MODELOS_GEMINI_FALLBACK = [
  MODELO_GEMINI_FLASH,
  'gemini-2.5-flash',
  'gemini-2.0-flash'
];

const MODELOS_OPENROUTER = [
  process.env.OPENROUTER_MODEL,
  `google/${MODELO_GEMINI_FLASH}`,
  'google/gemini-2.5-flash',
  'openai/gpt-4o-mini',
  'qwen/qwen2.5-vl-72b-instruct:free'
].filter(Boolean);

// =========================================================================
// CANDADO FLEXIBLE: RANGO 80%–85% INFORMATIVO (NO BLOQUEA EL ANÁLISIS)
// =========================================================================
function validarRango80a85(textoRespuesta) {
  if (!textoRespuesta || typeof textoRespuesta !== 'string') {
    return {
      aprobado: false,
      avisoRango: 'Sin texto devuelto por el modelo.',
      texto: `ℹ️ Sin análisis disponible en este turno para el rango ${CONFIG_ESTRATEGIA.rangoConfianzaMin}%–${CONFIG_ESTRATEGIA.rangoConfianzaMax}%.`
    };
  }

  const porcentajes = [...textoRespuesta.matchAll(/(\d{1,3}(?:[.,]\d+)?)\s*%/g)]
    .map(m => Number(m[1].replace(',', '.')))
    .filter(n => Number.isFinite(n) && n >= 0 && n <= 100);

  const dentroDeRango = porcentajes.filter(
    p => p >= CONFIG_ESTRATEGIA.rangoConfianzaMin && p <= CONFIG_ESTRATEGIA.rangoConfianzaMax
  );

  if (dentroDeRango.length === 0) {
    const aviso = `ℹ️ Nota de rango (${CONFIG_ESTRATEGIA.rangoConfianzaMin}%–${CONFIG_ESTRATEGIA.rangoConfianzaMax}%): no se detectó porcentaje explícito dentro de la banda; se entrega el análisis por contexto.`;
    return {
      aprobado: true,
      avisoRango: aviso,
      texto: `${aviso}\n\n${textoRespuesta}`
    };
  }

  return { aprobado: true, avisoRango: null, texto: textoRespuesta };
}

function validarAnclajeCaptura(textoRespuesta, textoUsuario = '') {
  if (!textoRespuesta || typeof textoRespuesta !== 'string') return false;
  const tokens = textoUsuario
    .toLowerCase()
    .split(/[^a-z0-9áéíóúñ]+/)
    .filter(t => t.length >= 4 && !['ver', 'imagen', 'adjunta', 'deporte', 'mercado', 'dardos', 'hockey'].includes(t));
  if (tokens.length === 0) return true;
  const lower = textoRespuesta.toLowerCase();
  return tokens.some(t => lower.includes(t));
}

function evaluarCandadoHockey(minutosParaInicio = null, esDardos = false) {
  if (esDardos) {
    return {
      estado: 'DARTS_CHECKOUT_180',
      bloqueado: false,
      nota: 'Dardos: validar tope 170, volumen de 180s por leg y regla de empate/nulo o dead heat.'
    };
  }
  if (typeof minutosParaInicio !== 'number' || Number.isNaN(minutosParaInicio)) {
    return {
      estado: 'REVISAR_1H',
      bloqueado: false,
      nota: 'Hockey: reconsultar 1 hora antes del puck drop si necesitas confirmar porteros titulares.'
    };
  }
  if (minutosParaInicio > CONFIG_ESTRATEGIA.hockeyReconsultaMinutos) {
    return {
      estado: 'PENDIENTE_1H',
      bloqueado: false,
      nota: `Hockey: faltan ${minutosParaInicio} min. Contexto preliminar activo; confirmar porteros 1h antes.`
    };
  }
  return {
    estado: 'VENTANA_1H_OK',
    bloqueado: false,
    nota: 'Hockey: dentro de la ventana de 1 hora previa al inicio.'
  };
}

async function consultarGeminiDirecto({ systemInstruction, promptTexto, imagenObj = null, temperature = 0.2, maxTokens = 2400 }) {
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
            generationConfig: { temperature, maxOutputTokens: maxTokens }
          })
        });

        const data = await response.json();
        if (!response.ok) continue;

        const texto = data?.candidates?.[0]?.content?.parts
          ?.map(p => p?.text || '')
          .join('\n')
          .trim();
        if (texto) return texto;
      } catch (_) {}
    }
  }
  return null;
}

async function consultarOpenRouterCascada({ systemInstruction, promptTexto, imagenObj = null, temperature = 0.2, maxTokens = 2400, webSearch = false }) {
  const apiKeys = obtenerOpenRouterKeys();
  if (apiKeys.length === 0) return null;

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
        const body = {
          model: modelo,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: contenidoUsuario }
          ],
          temperature,
          max_tokens: maxTokens
        };
        if (webSearch) body.plugins = [{ id: 'web', max_results: 5 }];

        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'HTTP-Referer': process.env.APP_URL || 'https://onrender.com',
            'X-Title': 'IA Pro Hockey 12 y Dardos'
          },
          body: JSON.stringify(body)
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
  throw ultimoError || new Error('No se obtuvo respuesta de OpenRouter.');
}

// =========================================================================
// AGENTE PRINCIPAL — PRONÓSTICO (SOPORTA TEXTO Y/O CAPTURA)
// =========================================================================
async function ejecutarAgenteDeportivoBwin({ ctxDeporte, textoUsuario = '', notas = '', imagenObj = null, minutosHockey = null }) {
  const apiKeys = obtenerOpenRouterKeys();
  const geminiKeys = obtenerGeminiApiKeys();
  if (apiKeys.length === 0 && geminiKeys.length === 0) {
    const err = new Error('Falta configurar OPENROUTER_API_KEY o GEMINI_API_KEY en Render.');
    err.statusCode = 500;
    throw err;
  }

  const horaColombia = obtenerFechaHoraColombia();
  const estadoHockey = evaluarCandadoHockey(minutosHockey, ctxDeporte.esDardos);

  const instruccionMercado = ctxDeporte.esDardos
    ? [
        `Deporte: Dardos | Mercado único: ${CONFIG_ESTRATEGIA.mercadoDardos} (tope 170).`,
        ctxDeporte.umbralDardos ? `Umbral/Cierre: ${ctxDeporte.umbralDardos}.` : '',
        ctxDeporte.noOcurrenciaPct ? `Referencia % NO ocurrencia: ${ctxDeporte.noOcurrenciaPct}.` : '',
        'Entrega: 1) Lectura de jugadores/cruce, 2) 180s por leg y Checkout más alto (tope 170), 3) % estimado de NO ocurrencia y regla de empate/nulo o dead heat.'
      ].filter(Boolean).join(' ')
    : [
        `Deporte: Hockey sobre Hielo | Mercado único: ${CONFIG_ESTRATEGIA.mercadoHockey} (sin empate).`,
        'Entrega: 1) Lectura de equipos y dinámica reciente, 2) Últimos 10 partidos / sin prórroga / tabla / viajes / ánimo / bajas y porteros, 3) Lectura en mercado 12 (referencia 80%–85%).'
      ].join(' ');

  const systemInstruction = `
${SYSTEM_PROMPT_HOCKEY_DARDOS}

Contexto operativo (Colombia): ${horaColombia}.
${instruccionMercado}
Rango de referencia: ${CONFIG_ESTRATEGIA.rangoConfianzaMin}%–${CONFIG_ESTRATEGIA.rangoConfianzaMax}%.
Nota operativa: ${estadoHockey.nota}
${imagenObj?.data ? 'Hay captura adjunta: lee lo visible y completa con contexto.' : 'Sin captura: analiza el cruce solicitado.'}
`.trim();

  const promptUsuario = [
    textoUsuario || 'Analizar cruce solicitado',
    notas ? `Notas/Condición: ${notas}` : ''
  ].filter(Boolean).join('\n');

  let textoBruto = await consultarGeminiDirecto({
    systemInstruction,
    promptTexto: promptUsuario,
    imagenObj,
    temperature: 0.2,
    maxTokens: 2500
  });

  if (!textoBruto) {
    textoBruto = await consultarOpenRouterCascada({
      systemInstruction,
      promptTexto: promptUsuario,
      imagenObj,
      temperature: 0.2,
      maxTokens: 2500,
      webSearch: true
    });
  }

  const validacion = validarRango80a85(textoBruto);
  const anclado = imagenObj?.data ? validarAnclajeCaptura(validacion.texto, textoUsuario) : true;
  const textoFinal = anclado
    ? validacion.texto
    : `⚠️ Alerta de anclaje: verifica los nombres del cruce.\n\n${validacion.texto}`;

  return {
    aprobado: validacion.aprobado,
    avisoRango: validacion.avisoRango,
    hockeyEstado: estadoHockey,
    texto: textoFinal
  };
}

async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const ctxDeporte = resolverContextoDeporte(body, query);
    const partido = extraerTexto(body.partido || body.evento || query.partido || query.evento);
    const notas = extraerTexto(body.notas || query.notas);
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
      const huellaImagen = `${imagenObj.data.length}_${imagenObj.data.slice(0, 160)}_${imagenObj.data.slice(-160)}`;
      claveCache = JSON.stringify({
        estrategia: CONFIG_ESTRATEGIA,
        ctxDeporte,
        huellaImagen,
        texto: `${ctxDeporte.deporte} ${partido} ${notas} ${consulta}`.trim().toLowerCase()
      });

      const enCache = obtenerDeCache(claveCache);
      if (enCache) {
        return res.status(200).json({
          ok: true,
          cached: true,
          agenteBwin: true,
          deporte: ctxDeporte.deporte,
          mercado: ctxDeporte.mercado,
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
      ctxDeporte,
      textoUsuario: `${ctxDeporte.deporte} ${partido} ${consulta}`.trim(),
      notas,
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
      avisoRango: resultado.avisoRango,
      hockeyEstado: resultado.hockeyEstado,
      deporte: ctxDeporte.deporte,
      mercado: ctxDeporte.mercado,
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

// =========================================================================
// ENDPOINT /api/top3-dia (3 MEJORES JUGADAS HOCKEY 12 / DARDOS CHECKOUT+180)
// =========================================================================
app.post('/api/top3-dia', async (req, res) => {
  try {
    const body = req.body || {};
    const ctxDeporte = resolverContextoDeporte(body, req.query || {});
    const notas = extraerTexto(body.notas);
    const consulta = extraerTexto(body.consulta);
    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    const systemInstruction = `
${SYSTEM_PROMPT_HOCKEY_DARDOS}

Tarea: Presentar hasta 3 jugadas destacadas del día en ${ctxDeporte.deporte} con mercado ${ctxDeporte.mercado} (referencia 80%–85%).
Hora Colombia: ${horaColombia}.
Si algún dato no está confirmado, usa "NO VERIFICADO (CONTINUAR CON CONTEXTO)" y entrega el análisis sin relleno.
`.trim();

    const promptTexto = [
      `Deporte: ${ctxDeporte.deporte} | Mercado: ${ctxDeporte.mercado}`,
      ctxDeporte.umbralDardos ? `Umbral dardos: ${ctxDeporte.umbralDardos}` : '',
      ctxDeporte.noOcurrenciaPct ? `NO ocurrencia: ${ctxDeporte.noOcurrenciaPct}` : '',
      consulta || `Busca y analiza las 3 mejores jugadas del día en ${ctxDeporte.mercado}.`,
      notas ? `Notas: ${notas}` : ''
    ].filter(Boolean).join('\n');

    let textoBruto = await consultarGeminiDirecto({
      systemInstruction,
      promptTexto,
      imagenObj,
      temperature: 0.2,
      maxTokens: 2400
    });

    if (!textoBruto) {
      textoBruto = await consultarOpenRouterCascada({
        systemInstruction,
        promptTexto,
        imagenObj,
        temperature: 0.2,
        maxTokens: 2400,
        webSearch: true
      });
    }

    const validacion = validarRango80a85(textoBruto);
    return res.status(200).json({
      ok: true,
      aprobado: validacion.aprobado,
      avisoRango: validacion.avisoRango,
      deporte: ctxDeporte.deporte,
      mercado: ctxDeporte.mercado,
      config: CONFIG_ESTRATEGIA,
      horaColombia,
      respuesta: validacion.texto,
      text: validacion.texto
    });
  } catch (err) {
    console.error('Error en /api/top3-dia:', err);
    return res.status(500).json({
      ok: false,
      error: 'Error al buscar el Top 3 del día.',
      detalle: err?.message || String(err)
    });
  }
});

// =========================================================================
// ENDPOINT /api/gemini-revisar
// =========================================================================
app.post('/api/gemini-revisar', async (req, res) => {
  try {
    const body = req.body || {};
    const ctxDeporte = resolverContextoDeporte(body, req.query || {});
    const modoRaw = extraerTexto(body.modo || body.mode || req.query?.modo).toLowerCase();
    const modo = modoRaw === 'estadisticas' ? 'estadisticas' : 'jugada';
    const consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.jugada
    );
    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    const systemInstruction = `
${SYSTEM_PROMPT_HOCKEY_DARDOS}
Deporte: ${ctxDeporte.deporte} | Mercado: ${ctxDeporte.mercado}.
Modo: ${modo}. Hora Colombia: ${horaColombia}. Modelo objetivo: ${MODELO_GEMINI_FLASH}.
`.trim();

    const promptTexto = consulta || (
      modo === 'estadisticas'
        ? `Revisa estadísticas y contexto para ${ctxDeporte.deporte} (${ctxDeporte.mercado}, referencia 80%–85%).`
        : `Revisa esta jugada en ${ctxDeporte.mercado} (referencia 80%–85%).`
    );

    let revision = await consultarGeminiDirecto({
      systemInstruction,
      promptTexto,
      imagenObj,
      temperature: 0.2,
      maxTokens: 1800
    });

    if (!revision) {
      revision = await consultarOpenRouterCascada({
        systemInstruction,
        promptTexto,
        imagenObj,
        temperature: 0.2,
        maxTokens: 1800,
        webSearch: true
      });
    }

    return res.status(200).json({
      ok: true,
      modo,
      deporte: ctxDeporte.deporte,
      mercado: ctxDeporte.mercado,
      config: CONFIG_ESTRATEGIA,
      modelo: MODELO_GEMINI_FLASH,
      proveedor: 'gemini+openrouter',
      horaColombia,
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

// =========================================================================
// ENDPOINT /api/openrouter-revisar
// =========================================================================
app.post('/api/openrouter-revisar', async (req, res) => {
  try {
    const body = req.body || {};
    const ctxDeporte = resolverContextoDeporte(body, req.query || {});
    const consulta = extraerTexto(body.consulta || body.mensaje || body.prompt || body.text);
    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    const systemInstruction = `
${SYSTEM_PROMPT_HOCKEY_DARDOS}
Deporte: ${ctxDeporte.deporte} | Mercado: ${ctxDeporte.mercado}.
Revisión directa vía OpenRouter. Hora Colombia: ${horaColombia}.
`.trim();

    const promptTexto = consulta || `Analiza este cruce en ${ctxDeporte.mercado} con referencia 80%–85%.`;

    const revision = await consultarOpenRouterCascada({
      systemInstruction,
      promptTexto,
      imagenObj,
      temperature: 0.2,
      maxTokens: 1800,
      webSearch: true
    });

    return res.status(200).json({
      ok: true,
      proveedor: 'openrouter',
      deporte: ctxDeporte.deporte,
      mercado: ctxDeporte.mercado,
      config: CONFIG_ESTRATEGIA,
      horaColombia,
      respuesta: revision,
      text: revision
    });
  } catch (err) {
    console.error('Error en /api/openrouter-revisar:', err);
    return res.status(500).json({
      ok: false,
      error: 'Error al ejecutar la revisión con OpenRouter.',
      detalle: err?.message || String(err)
    });
  }
});

// =========================================================================
// ENDPOINT /api/365scores-revisar (365Scores Hockey / DartScores Dardos)
// =========================================================================
app.post('/api/365scores-revisar', async (req, res) => {
  try {
    const body = req.body || {};
    const ctxDeporte = resolverContextoDeporte(body, req.query || {});
    const consulta = extraerTexto(body.consulta || body.mensaje || body.prompt || body.text);
    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    const systemInstruction = `
${SYSTEM_PROMPT_HOCKEY_DARDOS}
Cruce de referencia: ${ctxDeporte.fuenteCruce} | Deporte: ${ctxDeporte.deporte} | Mercado: ${ctxDeporte.mercado}.
Hora Colombia: ${horaColombia}.
`.trim();

    const promptTexto = consulta || `Cruza este partido en ${ctxDeporte.fuenteCruce} para ${ctxDeporte.mercado} (80%–85%).`;

    let revision = await consultarOpenRouterCascada({
      systemInstruction,
      promptTexto,
      imagenObj,
      temperature: 0.2,
      maxTokens: 1800,
      webSearch: true
    }).catch(() => null);

    if (!revision) {
      revision = await consultarGeminiDirecto({
        systemInstruction,
        promptTexto,
        imagenObj,
        temperature: 0.2,
        maxTokens: 1800
      });
    }

    if (!revision) {
      throw new Error(`No se pudo completar el cruce con ${ctxDeporte.fuenteCruce}.`);
    }

    return res.status(200).json({
      ok: true,
      fuente: ctxDeporte.fuenteCruce,
      deporte: ctxDeporte.deporte,
      mercado: ctxDeporte.mercado,
      config: CONFIG_ESTRATEGIA,
      horaColombia,
      respuesta: revision,
      text: revision
    });
  } catch (err) {
    console.error('Error en /api/365scores-revisar:', err);
    return res.status(500).json({
      ok: false,
      error: 'Error al consultar la fuente estadística.',
      detalle: err?.message || String(err)
    });
  }
});

app.get('/health', (req, res) => {
  return res.status(200).json({
    ok: true,
    estado: 'Servidor Hockey 12 + Dardos (Checkout más alto + 180) activo',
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
  return res.status(200).send('Servidor Hockey 12 + Dardos (Checkout más alto + 180) activo.');
});

app.post('/api/pronostico', procesarPronostico);
app.post(/.*/, procesarPronostico);

app.get(/^\/api\/.*/, (req, res) => {
  if (extraerTexto(req.query)) return procesarPronostico(req, res);
  return res.status(200).json({ ok: true, mensaje: 'Endpoint listo para POST con pantallazo.' });
});

app.use((req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) return res.sendFile(indexInPublic);
  if (fs.existsSync(indexInRoot)) return res.sendFile(indexInRoot);
  return res.status(200).send('Servidor Hockey 12 + Dardos (Checkout más alto + 180) activo.');
});

app.listen(PORT, () => {
  console.log(`Servidor Hockey 12 + Dardos activo en puerto ${PORT} | ${obtenerFechaHoraColombia()}`);
  const baseUrl = process.env.RENDER_EXTERNAL_URL || process.env.APP_URL || `http://127.0.0.1:${PORT}`;
  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/health`;

  setInterval(async () => {
    try {
      const resp = await fetch(healthUrl, { method: 'GET' });
      if (resp.ok) {
        totalLatidos += 1;
        ultimoLatido = obtenerFechaHoraColombia();
      }
    } catch (_) {}
  }, INTERVALO_LATIDO_MS);
});
