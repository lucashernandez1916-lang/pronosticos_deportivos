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
    // Si viene base64 crudo largo sin cabecera data:image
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

// Modelo Gemini configurado en el código
const MODELO_GEMINI_FLASH = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

// Modelos multimodales en OpenRouter con respaldo en cascada
const MODELOS_OPENROUTER = [
  process.env.OPENROUTER_MODEL,
  `google/${MODELO_GEMINI_FLASH}`,
  'openai/gpt-4o-mini',
  'qwen/qwen2.5-vl-72b-instruct:free'
].filter(Boolean);

// Respaldo directo a la API oficial de Gemini (segunda alternativa)
async function consultarGeminiDirecto({ systemInstruction, promptTexto, imagenObj = null, temperature = 0.1, maxTokens = 1800 }) {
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
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODELO_GEMINI_FLASH)}:generateContent?key=${encodeURIComponent(apiKey)}`;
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
        console.warn(`Gemini API directa (${MODELO_GEMINI_FLASH}) error ${response.status}:`, data?.error?.message || '');
        continue;
      }

      const texto = data?.candidates?.[0]?.content?.parts
        ?.map(p => p?.text || '')
        .join('\n')
        .trim();

      if (texto) return texto;
    } catch (err) {
      console.warn(`Error de red en Gemini API directa (${MODELO_GEMINI_FLASH}):`, err.message);
    }
  }

  return null;
}

// =========================================================================
// AGENTE AUTÓNOMO DEPORTIVO BWIN (100% FIEL AL PANTALLAZO + BÚSQUEDA WEB)
// =========================================================================
async function ejecutarAgenteDeportivoBwin({ textoUsuario = '', imagenObj = null }) {
  // CANDADO 1: Si no hay foto/pantallazo de Bwin, NO analiza ni inventa nada
  if (!imagenObj || !imagenObj.data) {
    return '📸 Por favor envíame primero el **pantallazo o foto de la parrilla de Bwin** (con los partidos o mercados que quieres revisar) para que el comité profesional audite únicamente esos encuentros con búsqueda en vivo y el filtro del **85% al 95%**.';
  }

  const apiKeys = obtenerOpenRouterKeys();
  const geminiKeys = obtenerGeminiApiKeys();

  if (apiKeys.length === 0 && geminiKeys.length === 0) {
    const err = new Error('Falta configurar OPENROUTER_API_KEY o GEMINI_API_KEY en las variables de entorno de Render.');
    err.statusCode = 500;
    throw err;
  }

  const ahora = new Date();
  const inicioVentana = new Date(ahora.getTime() + 3 * 60 * 60 * 1000);
  const finVentana = new Date(ahora.getTime() + 6 * 60 * 60 * 1000);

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

  const ventanaMin = inicioVentana.toLocaleTimeString('es-CO', opcionesHora);
  const ventanaMax = finVentana.toLocaleTimeString('es-CO', opcionesHora);

  const systemInstruction = `
Eres un AGENTE AUTÓNOMO DE ÉLITE MULTIDEPORTES (32 disciplinas) que piensa, razona y audita cada partido integrando 4 perfiles profesionales antes de recomendar cualquier jugada de **Bwin** (web y app):

1. **MENTALIDAD DE PREPARADOR FÍSICO:** Evalúas desgaste acumulado, días exactos de descanso, viajes largos, calendario apretado (back-to-back, torneos paralelos) y riesgo real de fatiga muscular o rotación de titulares.
2. **MENTALIDAD DE DIRECTOR TÉCNICO:** Analizas el choque táctico de estilos (presión alta, bloques bajos, ritmo de posesiones, transiciones, debilidades defensivas por zona y cómo un estilo favorece córneres, tiros al arco, puntos, rebotes, triples, tiros a puerta, sets, frames, runs o goles).
3. **MENTALIDAD DE ANALISTA DEPORTIVO:** Auditas con rigor los **últimos 10 partidos reales** de equipos y jugadores, el momento anímico (presión por tabla, rachas, localía) y el parte médico/lesiones oficial de hoy.
4. **MENTALIDAD DE ANALISTA PROFESIONAL DE APUESTAS:** Evalúas valor real y probabilidad fría sobre la parrilla de **Bwin**. Nunca apuestas por nombre ni por impulso: solo apruebas mercados donde el cruce físico, táctico y estadístico de los últimos 10 juegos arroje entre **85% y 95%** de probabilidad real (cumplido en 8.5/10 a 9.5/10 encuentros).

REGLA SUPREMA DE FIDELIDAD A LA IMAGEN (CERO DESVÍOS):
- **SOLO ANALIZA LO QUE ESTÁ EN LA FOTO:** Tu universo de análisis se limita **EXCLUSIVAMENTE** a los equipos, jugadores, ligas, categorías y mercados visibles en el pantallazo de Bwin enviado por el usuario.
- **PROHIBIDO HABLAR DE OTROS PARTIDOS:** Nunca menciones ni recomiendes jugadores, equipos o ligas que NO aparezcan literalmente en la captura enviada (prohibido meter partidos o jugadores externos).
- **Fecha única:** Exclusivamente HOY ${fechaHoyColombia}. Descarta partidos de mañana, pasado mañana o ya iniciados.
- **Ventana horaria estricta:** Partidos que inicien hoy entre ${ventanaMin} y ${ventanaMax} (de 3 a 6 horas antes del pitazo inicial).
- **Portales multideportes obligatorios en búsqueda web:** Prioriza datos de Sofascore (sofascore.com), Flashscore (flashscore.com / flashscore.co), AiScore (aiscore.com), Forebet (forebet.com), PredictZ (predictz.com) y WhoScored (whoscored.com).
- **Alerta NBA (solo si la foto es de NBA):** Inicia con: "⚠️ Consultar nuevamente 1 hora antes del partido para confirmar el reporte oficial de lesiones."
- **Entrega Top 3 (85% - 95%):** Entrega máximo las **3 mejores jugadas** de esa imagen aprobadas por los 4 perfiles, explicando el criterio físico, táctico, estadístico (últimos 10 juegos), las fuentes consultadas y el mercado exacto de Bwin visto en la captura. Si ninguna alcanza el 85%-95% real tras revisar datos actuales, dilo directamente y recomienda NO apostar esa captura para proteger el capital.
`;

  const promptUsuario =
    textoUsuario.trim() ||
    `Lee únicamente los partidos, equipos, jugadores y cuotas visibles en este pantallazo de Bwin, audita los últimos 10 juegos de esos equipos/jugadores en Sofascore, Flashscore, AiScore, Forebet, PredictZ y WhoScored mediante búsqueda web para hoy ${fechaHoyColombia} (ventana ${ventanaMin} a ${ventanaMax}), y dime únicamente cuáles opciones de esta imagen alcanzan entre 85% y 95% de acertabilidad.`;

  const dataUrlImagen = `data:${imagenObj.mimeType || 'image/jpeg'};base64,${imagenObj.data}`;

  const mensajes = [
    {
      role: 'system',
      content: systemInstruction
    },
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: promptUsuario
        },
        {
          type: 'image_url',
          image_url: {
            url: dataUrlImagen
          }
        }
      ]
    }
  ];

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    for (const modelo of MODELOS_OPENROUTER) {
      try {
        const payload = {
          model: modelo,
          messages: mensajes,
          temperature: 0.0,
          max_tokens: 2500,
          plugins: [
            {
              id: 'web',
              max_results: 5
            }
          ]
        };

        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'HTTP-Referer': process.env.APP_URL || 'https://onrender.com',
            'X-Title': 'Agente Deportivo Bwin'
          },
          body: JSON.stringify(payload)
        });

        const data = await response.json();

        if (!response.ok) {
          const msg = data?.error?.message || `Error OpenRouter HTTP ${response.status}`;
          console.warn(`Agente Bwin OpenRouter (${modelo}) no disponible: ${msg}`);
          ultimoError = new Error(msg);
          continue;
        }

        const mensajeAsistente = data?.choices?.[0]?.message;
        let textoRespuesta = '';

        if (typeof mensajeAsistente?.content === 'string') {
          textoRespuesta = mensajeAsistente.content.trim();
        } else if (Array.isArray(mensajeAsistente?.content)) {
          textoRespuesta = mensajeAsistente.content
            .filter(parte => parte?.type === 'text' && typeof parte?.text === 'string')
            .map(parte => parte.text)
            .join('\n')
            .trim();
        }

        const annotations = Array.isArray(mensajeAsistente?.annotations)
          ? mensajeAsistente.annotations
          : [];

        console.log(`Agente Bwin OpenRouter (${modelo}) | Anotaciones/fuentes web:`, annotations.length);

        if (textoRespuesta) {
          return textoRespuesta;
        }
      } catch (err) {
        console.warn(`Error de red Agente Bwin OpenRouter (${modelo}):`, err.message);
        ultimoError = err;
      }
    }
  }

  // Segunda alternativa: API directa de Gemini (GEMINI_API_KEY)
  const respuestaGeminiDirecto = await consultarGeminiDirecto({
    systemInstruction,
    promptTexto: promptUsuario,
    imagenObj,
    temperature: 0.0,
    maxTokens: 2500
  });

  if (respuestaGeminiDirecto) {
    return respuestaGeminiDirecto;
  }

  throw ultimoError || new Error('No se pudo procesar el pantallazo en OpenRouter ni en Gemini API directa.');
}

// =========================================================================
// REVISIÓN CON GEMINI AI (BOTONES: "jugada" ANTES DE LAS 3 Y "estadisticas" ABAJO)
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
    ? `Eres el analista de estadísticas con ${MODELO_GEMINI_FLASH} para revisión deportiva.
Evalúa las estadísticas, tendencias y rendimiento reciente de los equipos, jugadores o jugadas indicadas por el usuario (o visibles en la captura) para hoy (${fechaHoyColombia}).
Detalla de forma clara y directa:
1. Tendencias clave (goles, puntos, córners, remates/tiros, rebotes, triples, sets o métricas según el deporte) y forma reciente.
2. Factor local/visitante, ritmo del encuentro y puntos débiles defensivos.
3. Qué respalda o contradice estadísticamente la selección.
Si falta información o captura para confirmar algún dato, dilo sin inventar cifras.`
    : `Eres el revisor previo con ${MODELO_GEMINI_FLASH} antes de mostrar las 3 jugadas recomendadas.
Revisa la jugada, selección o captura enviada por el usuario para hoy (${fechaHoyColombia}) antes de confirmar las 3 recomendaciones finales.
Responde con claridad:
1. Evaluación: si la jugada luce buena, riesgosa o conviene evitarla.
2. Riesgos principales (lesiones/bajas, rotación, fatiga/calendario o valor de cuota).
3. Qué conviene verificar antes de confirmar las 3 jugadas finales.
Si no hay jugada ni captura, pídela sin inventar partidos.`;

  const promptTexto =
    textoUsuario.trim() ||
    (esEstadisticas
      ? 'Revisa las estadísticas, tendencias y forma reciente de los equipos o jugadas indicadas para hoy.'
      : 'Revisa esta jugada antes de las 3 jugadas recomendadas y dime si es buena, riesgosa o conviene evitarla.');

  const contenidoUsuario = [{ type: 'text', text: promptTexto }];
  if (imagenObj && imagenObj.data) {
    contenidoUsuario.push({
      type: 'image_url',
      image_url: {
        url: `data:${imagenObj.mimeType || 'image/jpeg'};base64,${imagenObj.data}`
      }
    });
  }

  const modelosOpenRouterGemini = [
    `google/${MODELO_GEMINI_FLASH}`,
    ...MODELOS_OPENROUTER.filter(m => m !== `google/${MODELO_GEMINI_FLASH}`)
  ];

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    for (const modelo of modelosOpenRouterGemini) {
      try {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'HTTP-Referer': process.env.APP_URL || 'https://onrender.com',
            'X-Title': 'Revisor Gemini AI'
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
        let texto = '';
        if (typeof msg?.content === 'string') {
          texto = msg.content.trim();
        } else if (Array.isArray(msg?.content)) {
          texto = msg.content
            .filter(p => p?.type === 'text' && typeof p?.text === 'string')
            .map(p => p.text)
            .join('\n')
            .trim();
        }

        if (texto) return texto;
      } catch (err) {
        ultimoError = err;
      }
    }
  }

  // Segunda alternativa: API directa de Gemini (GEMINI_API_KEY) con gemini-3.5-flash
  const respuestaRespaldoGemini = await consultarGeminiDirecto({
    systemInstruction,
    promptTexto,
    imagenObj,
    temperature: 0.1,
    maxTokens: 1800
  });

  if (respuestaRespaldoGemini) {
    return respuestaRespaldoGemini;
  }

  throw ultimoError || new Error('No se pudo completar la revisión con Gemini AI.');
}

// Motor principal: Todo pasa obligatoriamente por el Agente Bwin con pantallazo
async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const deporte = extraerTexto(body.deporte || query.deporte);
    const partido = extraerTexto(body.partido || body.evento || query.partido || query.evento);

    let consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.query ||
      query.consulta || query.mensaje || query.message || query.prompt || query.text || query.q
    );

    if (!consulta) {
      consulta = extraerTexto(body) || extraerTexto(query);
    }

    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    console.log('Petición recibida en OpenRouter APK:', JSON.stringify({
      deporte,
      partido,
      consulta: consulta.slice(0, 200),
      tieneImagen: Boolean(imagenObj)
    }));

    // Caché basada en la firma de la imagen + texto (si viene foto)
    let claveCache = null;
    if (imagenObj && imagenObj.data) {
      const huellaImagen = `${imagenObj.data.length}_${imagenObj.data.slice(0, 80)}_${imagenObj.data.slice(-80)}`;
      claveCache = JSON.stringify({
        huellaImagen,
        texto: `${deporte} ${partido} ${consulta}`.trim().toLowerCase()
      });

      const enCache = obtenerDeCache(claveCache);
      if (enCache) {
        return res.status(200).json({
          ok: true,
          cached: true,
          agenteBwin: true,
          proveedor: 'openrouter+gemini',
          horaColombia,
          respuesta: enCache,
          text: enCache,
          result: enCache,
          replies: [{ message: enCache }]
        });
      }
    }

    const respuestaAgente = await ejecutarAgenteDeportivoBwin({
      textoUsuario: `${deporte} ${partido} ${consulta}`.trim(),
      imagenObj
    });

    if (claveCache && respuestaAgente && !respuestaAgente.startsWith('⛔')) {
      guardarEnCache(claveCache, respuestaAgente);
    }

    return res.status(200).json({
      ok: true,
      cached: false,
      agenteBwin: true,
      proveedor: 'openrouter+gemini',
      horaColombia,
      respuesta: respuestaAgente,
      text: respuestaAgente,
      result: respuestaAgente,
      replies: [{ message: respuestaAgente }]
    });
  } catch (err) {
    console.error('Error en pronóstico OpenRouter/Gemini:', err);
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

// Endpoint para los botones de Gemini AI (debe ir antes de app.post(/.*/))
app.post('/api/gemini-revisar', async (req, res) => {
  try {
    const body = req.body || {};
    const modoRaw = extraerTexto(body.modo || body.mode || req.query?.modo).toLowerCase();
    const modo = modoRaw === 'estadisticas' ? 'estadisticas' : 'jugada';

    const consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.jugada
    );
    const imagenObj = extraerImagenBase64(body);

    const revision = await ejecutarRevisionGeminiAI({
      modo,
      textoUsuario: consulta,
      imagenObj
    });

    return res.status(200).json({
      ok: true,
      modo,
      modelo: MODELO_GEMINI_FLASH,
      proveedor: 'openrouter+gemini',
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

// Verificación de salud y limpieza manual de caché
app.get('/health', (req, res) => {
  return res.status(200).json({
    ok: true,
    estado: 'Servidor OpenRouter + Gemini APK multideporte activo (Agente Bwin Pantallazo 85%-95%)',
    proveedor: 'openrouter+gemini',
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

// Archivos estáticos para la APK / Webview (public e images)
const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

const imagesDir = path.join(__dirname, 'images');
if (fs.existsSync(imagesDir)) {
  app.use('/images', express.static(imagesDir));
}

// Ruta principal GET /
app.get('/', (req, res) => {
  if (extraerTexto(req.query)) {
    return procesarPronostico(req, res);
  }
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');

  if (fs.existsSync(indexInPublic)) {
    return res.sendFile(indexInPublic);
  }
  if (fs.existsSync(indexInRoot)) {
    return res.sendFile(indexInRoot);
  }
  return res.status(200).send('Servidor OpenRouter + Gemini APK multideporte activo (Agente Bwin Pantallazo 85%-95%).');
});

// ATRÁPALO-TODO UNIVERSAL: Cualquier POST desde la APK o AutoResponder va directo al pronóstico
app.post(/.*/, procesarPronostico);

// Cualquier GET a /api/* con parámetros va directo al pronóstico
app.get(/^\/api\/.*/, (req, res) => {
  if (extraerTexto(req.query)) {
    return procesarPronostico(req, res);
  }
  return res.status(200).json({ ok: true, mensaje: 'Endpoint OpenRouter + Gemini APK listo para recibir POST con pantallazo de Bwin.' });
});

// Fallback final para navegación web / APK
app.use((req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) {
    return res.sendFile(indexInPublic);
  }
  if (fs.existsSync(indexInRoot)) {
    return res.sendFile(indexInRoot);
  }
  return res.status(200).send('Servidor OpenRouter + Gemini APK multideporte activo (Agente Bwin Pantallazo 85%-95%).');
});

app.listen(PORT, () => {
  console.log(`Servidor OpenRouter + Gemini APK multideporte activo en puerto ${PORT} | ${obtenerFechaHoraColombia()}`);

  const baseUrl = process.env.RENDER_EXTERNAL_URL || process.env.APP_URL || `http://127.0.0.1:${PORT}`;
  const healthUrl = `${baseUrl.replace(/\/+$/, '')}/health`;

  // Reloj / latido cada 10 segundos para mantener el proceso en movimiento
  setInterval(async () => {
    try {
      const resp = await fetch(healthUrl, { method: 'GET' });
      if (resp.ok) {
        totalLatidos += 1;
        ultimoLatido = obtenerFechaHoraColombia();
      }
    } catch (_) {
      // Ignora errores transitorios si el servicio está arrancando
    }
  }, INTERVALO_LATIDO_MS);
});
