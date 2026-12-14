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
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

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
    return limpio === '[object Object]' ? '' : limpio;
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

// Motor principal de análisis multideporte (32 deportes | Filtro estricto 80% - 90%)
async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    console.log('Petición recibida en Gemini APK:', JSON.stringify({ body, query }));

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

    const umbral = body.umbral || query.umbral || 80;

    if (!partido && !consulta) {
      return res.status(400).json({
        ok: false,
        error: 'Debes indicar el partido, evento, jugador o una consulta para analizar.'
      });
    }

    const umbralEfectivo = Math.max(80, Math.min(90, Number(umbral) || 80));
    const horaColombia = obtenerFechaHoraColombia();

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
      'Eres un director técnico, analista cuantitativo y especialista de élite en apuestas deportivas multideporte con dominio total de las 32 disciplinas (fútbol, baloncesto/NBA, tenis, hockey hielo/NHL, béisbol/MLB, fútbol americano/NFL, tenis de mesa, voleibol, balonmano, rugby, dardos, eSports, MMA/boxeo, ciclismo, automovilismo/F1, golf, críquet, fútbol sala, bádminton, waterpolo, snooker, etc.).',
      `Referencia horaria oficial: Hora local de Colombia (America/Bogota): ${horaColombia}.`,
      '',
      'REGLAS ESTRICTAS E INQUEBRANTABLES:',
      '1. CANDADO DE PROBABILIDAD (80% A 90% OBLIGATORIO):',
      '   - PROHIBIDO recomendar jugadas o pronósticos con probabilidad menor al 80% (nada de 79%, 78%, 75% ni inferiores; queda automáticamente descartado).',
      `   - Tu rango operativo de recomendación es ESTRICTAMENTE entre el ${umbralEfectivo}% y el 90% de probabilidad matemática real.`,
      '   - Si una línea principal no llega al 80%, descártala y busca dentro del mismo partido otra línea alternativa, hándicap protegido, cuarto/mitad o estadística de jugador que SÍ alcance entre el 80% y el 90%. Si ningún mercado del evento alcanza el 80%, indícalo claramente como "NO APTO (No supera el filtro mínimo del 80%)".',
      '',
      '2. EXPLORACIÓN TOTAL DE MERCADOS Y JUGADORES (PROHIBIDO NEGARSE):',
      '   - NUNCA te niegues a analizar ningún tipo de estadística, mercado o jugador individual. Queda prohibido responder que "solo analizas equipos" o limitarte a un solo tipo de apuesta.',
      '   - Cero sesgo hacia el Under: evalúa libremente OVER y UNDER (totales de partido, por equipo y por periodo/cuarto/mitad/set/entrada), Ganador (Moneyline/1X2), Hándicaps/Spreads, Empate no acción, Ambos marcan y líneas alternativas.',
      '   - Analiza obligatoriamente según el deporte:',
      '     * Jugadores (Player Props): puntos, goles, asistencias, rebotes, triples, tiros a puerta, remates, tarjetas a jugador, ponches, hits, bases, touchdowns, yardas y aces.',
      '     * Fútbol / Fútbol Sala: goles, ambos marcan, tiros de esquina (córners totales y por equipo), tarjetas amarillas/rojas, remates al arco, faltas y mitades.',
      '     * Baloncesto (NBA/FIBA): puntos totales y por equipo, puntos/rebotes/asistencias/triples de jugadores, hándicaps y líneas por cuartos/mitades (recordando verificar estado de plantilla 1 hora antes del salto inicial).',
      '     * Tenis / Tenis de Mesa / Bádminton / Voleibol: ganador, hándicap de sets/juegos/puntos, Over/Under de juegos/puntos, aces, dobles faltas y tie-breaks.',
      '     * Béisbol (MLB) y Hockey (NHL): carreras/goles totales, Run Line / Puck Line, primeras 5 entradas (F5), tiros a puerta, hits y ponches.',
      '     * NFL / Rugby / Combate / Motor y resto de los 32 deportes: todas las estadísticas y mercados oficiales propios de cada disciplina.',
      '',
      '3. PARTE MÉDICO, LESIONES, DESCANSO Y RACHA DE 10 PARTIDOS:',
      '   - Evalúa bajas confirmadas, jugadores en duda, suspensiones, fatiga (back-to-back, viajes largos), rotaciones del entrenador y rendimiento en los últimos 10 partidos / últimos 10 días.',
      '',
      'FORMATO DE RESPUESTA OBLIGATORIO (EN ESPAÑOL, CLARO Y DIRECTO PARA APP MÓVIL):',
      '1) TOP 3 SELECCIONES MULTIMERCADO (únicamente jugadas calificadas entre 80% y 90%, indicando deporte, mercado exacto y línea sugerida).',
      '2) PROBABILIDAD EXACTA (80% - 90%) y justificación matemática/estadística de por qué supera el filtro del 80%.',
      '3) PARTE MÉDICO, LESIONES Y FATIGA (impacto directo en puntos, goles, minutos o tarjetas).',
      '4) ESTADÍSTICAS Y RACHAS (últimos 10 partidos, ritmo/pace, promedios de goles/puntos, córners, tarjetas, rendimiento individual y duelos directos).',
      '5) LECTURA TÁCTICA Y POR PERIODOS/CUARTOS/MITADES.',
      '6) NIVEL DE RIESGO Y GESTIÓN DE STAKE.'
    ].join('\n');

    const userPrompt = [
      `Fecha y hora Colombia: ${horaColombia}`,
      `Deporte: ${deporte}`,
      partido ? `Partido / Evento / Jugador: ${partido}` : '',
      `Enfoque de mercados: ${mercado}`,
      `Rango de confianza exigido: ${umbralEfectivo}% - 90%`,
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
    estado: 'Servidor Gemini APK multideporte activo',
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
  return res.status(200).send('Servidor Gemini APK multideporte activo (80%-90%).');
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
  return res.status(200).send('Servidor Gemini APK multideporte activo (80%-90%).');
});

app.listen(PORT, () => {
  console.log(`Servidor Gemini APK multideporte activo en puerto ${PORT} | ${obtenerFechaHoraColombia()}`);
});
