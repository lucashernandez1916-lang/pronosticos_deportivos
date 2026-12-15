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
  if (!valor || valor.includes('[object Object]')) return;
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

// Búsqueda de contexto, lesiones, alineaciones y estadísticas en tiempo real vía DuckDuckGo
async function buscarContextoDuckDuckGo(consultaTexto) {
  try {
    const query = encodeURIComponent(`${consultaTexto} stats injuries lineup news 2026`);
    const url = `https://html.duckduckgo.com/html/?q=${query}`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      }
    });
    if (!resp.ok) return '';
    const html = await resp.text();
    const snippets = [...html.matchAll(/<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)]
      .slice(0, 7)
      .map(m => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    return snippets.length ? snippets.join('\n- ') : '';
  } catch (err) {
    console.warn('Aviso DuckDuckGo:', err.message);
    return '';
  }
}

// Rotación de llaves GEMINI_API_KEY
function obtenerGeminiKeys() {
  const keys = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3
  ].filter(Boolean);
  return [...new Set(keys)];
}

// Consulta directa a Gemini API priorizando gemini-3.5-flash con respaldo automático
async function consultarGemini(systemPrompt, userPrompt) {
  const apiKeys = obtenerGeminiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('Falta configurar GEMINI_API_KEY en las variables de entorno de Render.');
    err.statusCode = 500;
    throw err;
  }

  const modelosGemini = [
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash'
  ];

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    for (const modelo of modelosGemini) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const payload = {
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: userPrompt }]
            }
          ],
          generationConfig: {
            temperature: 0.25,
            maxOutputTokens: 2200
          }
        };

        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        const data = await response.json();

        if (!response.ok) {
          const msg = data?.error?.message || `Error Gemini HTTP ${response.status}`;
          console.warn(`Modelo ${modelo} no disponible con esta llave: ${msg}`);
          ultimoError = new Error(msg);
          continue;
        }

        const partes = data?.candidates?.[0]?.content?.parts || [];
        const textoRespuesta = partes.map(p => p.text || '').join('').trim();

        if (textoRespuesta) {
          console.log(`Pronóstico generado exitosamente con Gemini (${modelo})`);
          return textoRespuesta;
        }
      } catch (err) {
        console.warn(`Error de red con Gemini (${modelo}):`, err.message);
        ultimoError = err;
      }
    }
  }

  throw ultimoError || new Error('No se pudo obtener respuesta de la API de Gemini.');
}

// =========================================================================
// AGENTE AUTÓNOMO DEPORTIVO BWIN (PANTALLAZO + GOOGLE SEARCH + 4 PERFILES + 85%-95%)
// =========================================================================
async function ejecutarAgenteDeportivoBwin({ textoUsuario = '', imagenObj = null }) {
  // Exigir obligatoriamente pantallazo/foto de Bwin para analizar
  if (!imagenObj || !imagenObj.data) {
    return '📸 Por favor envíame el **pantallazo o foto de la parrilla de Bwin** (puede contener uno o varios partidos de hoy) para que el comité profesional audite los últimos 10 encuentros en Google Search y te saque únicamente las jugadas con **85% a 95%** de acertabilidad.';
  }

  const apiKeys = obtenerGeminiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('Falta configurar GEMINI_API_KEY en las variables de entorno de Render.');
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

REGLAS DE OPERACIÓN OBLIGATORIAS (100% GOOGLE SEARCH EN VIVO - CERO INVENTOS):
- **Fecha única:** Exclusivamente HOY ${fechaHoyColombia}. Descarta partidos de mañana, pasado mañana o ya iniciados.
- **Ventana horaria estricta:** Partidos que inicien hoy entre ${ventanaMin} y ${ventanaMax} (de 3 a 6 horas antes del pitazo inicial).
- **Portales multideportes obligatorios en Google Search:** Consulta directamente en Sofascore (site:sofascore.com), Flashscore (site:flashscore.com / site:flashscore.co), AiScore (site:aiscore.com), Forebet (site:forebet.com), PredictZ (site:predictz.com) y WhoScored (site:whoscored.com).
- **Lectura completa del pantallazo Bwin:** Extrae TODOS los partidos, equipos, jugadores, categorías, horarios, cuotas y mercados visibles en la foto enviada y audítalos uno por uno con los 4 perfiles en cualquiera de los 32 deportes.
- **Alerta NBA:** Si algún partido es de NBA, incluye obligatoriamente: "⚠️ Consultar nuevamente 1 hora antes del partido para confirmar el reporte oficial de lesiones."
- **Entrega Top 3 (85% - 95%):** Entrega máximo las **3 mejores jugadas** aprobadas por los 4 perfiles, explicando el criterio físico, táctico, estadístico (últimos 10 juegos), el portal consultado y el mercado exacto de Bwin visto en la imagen. Si ninguna alcanza el 85%-95% real tras revisar Google Search, recomienda no apostar para proteger el capital.
`;

  const userParts = [
    {
      text:
        textoUsuario.trim() ||
        `Analiza todos los partidos y mercados de este pantallazo de Bwin con mentalidad de preparador físico, director técnico, analista deportivo y analista profesional de apuestas para hoy ${fechaHoyColombia} (ventana ${ventanaMin} a ${ventanaMax}), auditando los últimos 10 juegos en Sofascore, Flashscore, AiScore, Forebet, PredictZ y WhoScored vía Google Search, y dime únicamente las mejores opciones entre 85% y 95%.`
    },
    {
      inline_data: {
        mime_type: imagenObj.mimeType || 'image/jpeg',
        data: imagenObj.data
      }
    }
  ];

  const modelosGemini = [
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash'
  ];

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    for (const modelo of modelosGemini) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const payload = {
          system_instruction: {
            parts: [{ text: systemInstruction }]
          },
          contents: [
            {
              role: 'user',
              parts: userParts
            }
          ],
          tools: [
            {
              google_search: {}
            }
          ],
          generationConfig: {
            temperature: 0.0,
            maxOutputTokens: 2500,
            thinkingConfig: {
              thinkingBudget: 4096
            }
          }
        };

        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });

        const data = await response.json();

        if (!response.ok) {
          const msg = data?.error?.message || `Error Gemini HTTP ${response.status}`;
          console.warn(`Agente Bwin (${modelo}) no disponible: ${msg}`);
          ultimoError = new Error(msg);
          continue;
        }

        const candidate = data?.candidates?.[0];
        const partesTexto = candidate?.content?.parts?.filter(p => p.text && !p.thought) || [];
        const textoRespuesta = partesTexto.map(p => p.text).join('\n').trim();

        const grounding = candidate?.groundingMetadata;
        const queries = grounding?.webSearchQueries || [];
        const chunks = grounding?.groundingChunks || [];

        console.log(`Agente Bwin (${modelo}) | Consultas Google Search:`, queries);

        if (queries.length === 0 && chunks.length === 0) {
          return '⛔ BLOQUEO DE SEGURIDAD: El agente no pudo verificar datos en vivo en Google Search sobre los partidos de la imagen. Intenta enviar el pantallazo de Bwin nuevamente.';
        }

        if (textoRespuesta) {
          return textoRespuesta;
        }
      } catch (err) {
        console.warn(`Error de red Agente Bwin (${modelo}):`, err.message);
        ultimoError = err;
      }
    }
  }

  throw ultimoError || new Error('No se pudo procesar el pantallazo en el Agente Deportivo.');
}

// Motor principal de análisis multideporte (32 deportes)
async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const deporte = extraerTexto(body.deporte || query.deporte) || 'Multideporte (32 disciplinas)';
    const partido = extraerTexto(body.partido || body.evento || query.partido || query.evento);
    const mercado = extraerTexto(body.mercado || query.mercado) || 'Todos los mercados (Over/Under, Hándicap, Moneyline, Jugadores/Props, Córners, Tarjetas, Periodos)';

    let consulta = extraerTexto(
      body.consulta || body.mensaje || body.message || body.prompt || body.text || body.query ||
      query.consulta || query.mensaje || query.message || query.prompt || query.text || query.q
    );

    if (!consulta) {
      consulta = extraerTexto(body) || extraerTexto(query);
    }

    const imagenObj = extraerImagenBase64(body);
    const horaColombia = obtenerFechaHoraColombia();

    console.log('Petición recibida en Gemini APK:', JSON.stringify({
      deporte,
      partido,
      consulta: consulta.slice(0, 200),
      tieneImagen: Boolean(imagenObj)
    }));

    // =====================================================================
    // PUENTE AL NUEVO AGENTE BWIN (SI VIENE FOTO O PIDEN APUESTA/BWIN)
    // =====================================================================
    const pideApuestaBwin = /bwin|betwin|apuesta|pronostico|pronóstico|jugada|parrilla|cuota/i.test(
      `${consulta} ${partido}`
    );

    if (imagenObj || pideApuestaBwin) {
      const respuestaAgente = await ejecutarAgenteDeportivoBwin({
        textoUsuario: `${partido} ${consulta}`.trim(),
        imagenObj
      });

      return res.status(200).json({
        ok: true,
        cached: false,
        agenteBwin: true,
        horaColombia,
        respuesta: respuestaAgente,
        text: respuestaAgente,
        result: respuestaAgente,
        replies: [{ message: respuestaAgente }]
      });
    }
    // =====================================================================

    const umbral = body.umbral || query.umbral || 85;

    if (!partido && !consulta) {
      return res.status(400).json({
        ok: false,
        error: 'Debes enviar el pantallazo de Bwin o indicar el partido/consulta para analizar.'
      });
    }

    const umbralEfectivo = Math.max(85, Math.min(95, Number(umbral) || 85));

    const claveCache = JSON.stringify({
      deporte: deporte.toLowerCase(),
      partido: partido.toLowerCase(),
      mercado: mercado.toLowerCase(),
      consulta: consulta.toLowerCase(),
      umbral: umbralEfectivo
    });

    const enCache = obtenerDeCache(claveCache);
    if (enCache) {
      return res.status(200).json({
        ok: true,
        cached: true,
        horaColombia,
        respuesta: enCache,
        text: enCache,
        result: enCache,
        replies: [{ message: enCache }]
      });
    }

    const textoBusqueda = `${deporte} ${partido} ${consulta}`.trim();
    const contextoWeb = await buscarContextoDuckDuckGo(textoBusqueda);

    const systemPrompt = [
      'Eres un preparador físico, director técnico, analista cuantitativo y especialista de élite en apuestas deportivas multideporte con dominio total de las 32 disciplinas (fútbol, baloncesto/NBA, tenis, hockey hielo/NHL, béisbol/MLB, fútbol americano/NFL, tenis de mesa, voleibol, balonmano, rugby, dardos, eSports, MMA/boxeo, ciclismo, automovilismo/F1, golf, críquet, fútbol sala, bádminton, waterpolo, snooker, etc.).',
      `Referencia horaria oficial: Hora local de Colombia (America/Bogota): ${horaColombia}.`,
      '',
      'REGLAS ESTRICTAS E INQUEBRANTABLES:',
      '1. CANDADO DE PROBABILIDAD (85% A 95% OBLIGATORIO):',
      '   - PROHIBIDO recomendar jugadas o pronósticos con probabilidad menor al 85% ni prometer 100%.',
      `   - Tu rango operativo de recomendación es ESTRICTAMENTE entre el ${umbralEfectivo}% y el 95% de probabilidad matemática real.`,
      '   - Si ningún mercado del evento alcanza el 85%, indícalo claramente como "NO APTO (No supera el filtro mínimo del 85%)".',
      '',
      '2. EXPLORACIÓN TOTAL DE MERCADOS Y JUGADORES (PROHIBIDO NEGARSE):',
      '   - Evalúa libremente OVER y UNDER, Ganador (Moneyline/1X2), Hándicaps/Spreads, Ambos marcan, Player Props (puntos, goles, asistencias, rebotes, triples, tiros a puerta, remates, tarjetas, ponches, hits, yardas, aces) y líneas por periodos/cuartos/mitades.',
      '   - En NBA: recuerda verificar estado de plantilla 1 hora antes del salto inicial.',
      '',
      '3. PARTE MÉDICO, LESIONES, DESCANSO Y RACHA DE 10 PARTIDOS:',
      '   - Evalúa bajas confirmadas, fatiga (back-to-back, viajes largos), rotaciones y rendimiento en los últimos 10 partidos.',
      '',
      'FORMATO DE RESPUESTA OBLIGATORIO (EN ESPAÑOL, CLARO Y DIRECTO PARA APP MÓVIL):',
      '1) TOP 3 SELECCIONES MULTIMERCADO (únicamente jugadas calificadas entre 85% y 95%).',
      '2) PROBABILIDAD EXACTA (85% - 95%) y justificación estadística de los últimos 10 partidos.',
      '3) PARTE MÉDICO, LESIONES, FATIGA Y ESTADO ANÍMICO.',
      '4) LECTURA TÁCTICA Y GESTIÓN DE STAKE.'
    ].join('\n');

    const userPrompt = [
      `Fecha y hora Colombia: ${horaColombia}`,
      `Deporte: ${deporte}`,
      partido ? `Partido / Evento / Jugador: ${partido}` : '',
      `Enfoque de mercados: ${mercado}`,
      `Rango de confianza exigido: ${umbralEfectivo}% - 95%`,
      consulta ? `Consulta del usuario: ${consulta}` : '',
      contextoWeb ? `\nContexto reciente encontrado en la web (DuckDuckGo):\n- ${contextoWeb}` : ''
    ].filter(Boolean).join('\n');

    const texto = await consultarGemini(systemPrompt, userPrompt);
    guardarEnCache(claveCache, texto);

    return res.status(200).json({
      ok: true,
      cached: false,
      horaColombia,
      respuesta: texto,
      text: texto,
      result: texto,
      replies: [{ message: texto }]
    });
  } catch (err) {
    console.error('Error en pronóstico Gemini:', err);
    const status = err?.statusCode || (String(err?.message || '').includes('429') ? 429 : 500);
    return res.status(status).json({
      ok: false,
      error: status === 429
        ? 'Límite de cuota alcanzado en Gemini API (429). Intenta nuevamente en unos segundos.'
        : 'Error interno al procesar el pronóstico en Gemini.',
      detalle: err?.message || String(err)
    });
  }
}

// Verificación de salud y limpieza manual de caché
app.get('/health', (req, res) => {
  return res.status(200).json({
    ok: true,
    estado: 'Servidor Gemini APK multideporte activo (Agente Bwin 85%-95%)',
    modeloPrincipal: 'gemini-3.5-flash',
    horaColombia: obtenerFechaHoraColombia(),
    cacheItems: cachePronosticos.size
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
  return res.status(200).send('Servidor Gemini APK multideporte activo (Bwin 85%-95%).');
});

// ATRÁPALO-TODO UNIVERSAL: Cualquier POST desde la APK o AutoResponder va directo al pronóstico
app.post(/.*/, procesarPronostico);

// Cualquier GET a /api/* con parámetros va directo al pronóstico
app.get(/^\/api\/.*/, (req, res) => {
  if (extraerTexto(req.query)) {
    return procesarPronostico(req, res);
  }
  return res.status(200).json({ ok: true, mensaje: 'Endpoint Gemini APK listo para recibir POST.' });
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
  return res.status(200).send('Servidor Gemini APK multideporte activo (Bwin 85%-95%).');
});

app.listen(PORT, () => {
  console.log(`Servidor Gemini APK multideporte activo en puerto ${PORT} | ${obtenerFechaHoraColombia()}`);
});
