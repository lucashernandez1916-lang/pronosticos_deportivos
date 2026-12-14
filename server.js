import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Caché en memoria (30 minutos) para evitar errores 429 en consultas repetidas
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
  cachePronosticos.set(clave, {
    valor,
    expira: Date.now() + CACHE_TTL_MS
  });
}

// Soporte para rotación de múltiples llaves GEMINI_API_KEY
function obtenerApiKeys() {
  const keys = [
    process.env.GEMINI_API_KEY,
    process.env.GEMINI_API_KEY_1,
    process.env.GEMINI_API_KEY_2,
    process.env.GEMINI_API_KEY_3
  ].filter(Boolean);
  return [...new Set(keys)];
}

async function consultarGeminiConRespaldo(prompt, usarBusquedaWeb = true) {
  const apiKeys = obtenerApiKeys();
  if (apiKeys.length === 0) {
    const err = new Error('Falta configurar GEMINI_API_KEY en las variables de entorno.');
    err.statusCode = 500;
    throw err;
  }

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    const ai = new GoogleGenAI({ apiKey });

    // Intento 1: con Google Search Grounding (datos, lesiones y cuotas en tiempo real)
    if (usarBusquedaWeb) {
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: prompt,
          config: {
            tools: [{ googleSearch: {} }]
          }
        });
        if (response?.text) return response.text;
      } catch (err) {
        ultimoError = err;
        const msg = String(err?.message || err);
        if (!msg.includes('429') && !msg.toLowerCase().includes('quota') && !msg.toLowerCase().includes('tool')) {
          continue;
        }
      }
    }

    // Intento 2: consulta estándar sin Google Search (respaldo anti-429)
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt
      });
      if (response?.text) return response.text;
    } catch (err) {
      ultimoError = err;
    }
  }

  throw ultimoError || new Error('No se pudo obtener respuesta de la API de Gemini.');
}

// Lógica central de análisis (32 deportes, todos los mercados, filtro estricto 80% - 90%)
async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    const deporte = String(body.deporte || query.deporte || 'Multideporte (32 disciplinas)');
    const partido = String(body.partido || body.evento || query.partido || '');
    const mercado = String(body.mercado || query.mercado || 'Todos los mercados (Over/Under, Hándicap, Jugadores, Córners, Tarjetas, Periodos)');
    const consulta = String(body.consulta || body.mensaje || body.message || body.prompt || query.consulta || '');
    const umbral = body.umbral || query.umbral || 80;

    if (!partido && !consulta) {
      return res.status(400).json({
        ok: false,
        error: 'Debes indicar el partido, evento, jugador o una consulta para analizar.'
      });
    }

    // Candado estricto: mínimo 80%, máximo 90%
    const umbralEfectivo = Math.max(80, Math.min(90, Number(umbral) || 80));

    const claveCache = JSON.stringify({
      deporte: deporte.trim().toLowerCase(),
      partido: partido.trim().toLowerCase(),
      mercado: mercado.trim().toLowerCase(),
      consulta: consulta.trim().toLowerCase(),
      umbral: umbralEfectivo
    });

    const enCache = obtenerDeCache(claveCache);
    if (enCache) {
      return res.status(200).json({
        ok: true,
        cached: true,
        respuesta: enCache,
        replies: [{ message: enCache }]
      });
    }

    const prompt = [
      'Eres un analista profesional de élite en apuestas deportivas multideporte con dominio absoluto de los 32 deportes (fútbol, baloncesto/NBA, tenis, hockey hielo/NHL, béisbol/MLB, fútbol americano/NFL, tenis de mesa, voleibol, balonmano, rugby, dardos, eSports, MMA/boxeo, ciclismo, automovilismo/F1, golf, críquet, fútbol sala, bádminton, waterpolo, snooker, etc.).',
      '',
      'REGLAS ESTRICTAS E INQUEBRANTABLES:',
      '1. CANDADO DE PROBABILIDAD (80% A 90% OBLIGATORIO):',
      '   - PROHIBIDO recomendar jugadas o pronósticos con probabilidad menor al 80% (nada de 78%, 75% ni inferiores; eso no sirve y queda descartado).',
      `   - Tu rango operativo de recomendación es ESTRICTAMENTE entre el ${umbralEfectivo}% y el 90% de probabilidad matemática real.`,
      '   - Si una línea o mercado tiene menos del 80%, descártalo automáticamente y busca dentro del mismo partido otro mercado, línea alternativa, hándicap ajustado, cuarto/mitad o prop de jugador que SÍ alcance entre el 80% y el 90%. Si ningún mercado del evento llega al 80%, indícalo claramente como "NO APTO (No alcanza el umbral mínimo del 80%)".',
      '',
      '2. EXPLORACIÓN TOTAL DE ESTADÍSTICAS Y MERCADOS (PROHIBIDO NEGARSE):',
      '   - NUNCA te niegues a analizar ningún tipo de estadística, mercado o jugador individual. Queda prohibido responder que "solo analizas equipos" o limitarse a un solo mercado.',
      '   - Cero sesgo hacia el Under: evalúa libremente OVER y UNDER (totales de partido, por equipo y por periodo/cuarto/mitad/set/entrada), Ganador (Moneyline/1X2), Hándicaps/Spreads, Empate no acción, Ambos marcan y líneas alternativas.',
      '   - Analiza obligatoriamente según el deporte:',
      '     * Jugadores (Player Props): puntos, goles, asistencias, rebotes, triples, tiros a puerta, remates, tarjetas a jugador, ponches, hits, bases, touchdowns, yardas y aces.',
      '     * Fútbol / Fútbol Sala: goles, ambos marcan, tiros de esquina (córners totales y por equipo), tarjetas amarillas/rojas, remates al arco, faltas y mitades.',
      '     * Baloncesto (NBA/FIBA): puntos totales y por equipo, puntos/rebotes/asistencias/triples de jugadores, hándicaps y líneas por cuartos/mitades.',
      '     * Tenis / Tenis de Mesa / Bádminton / Voleibol: ganador, hándicap de sets/juegos/puntos, Over/Under de juegos/puntos, aces, dobles faltas y tie-breaks.',
      '     * Béisbol (MLB) y Hockey (NHL): carreras/goles totales, Run Line / Puck Line, primeras 5 entradas (F5), tiros a puerta, hits y ponches.',
      '     * NFL / Rugby / Combate / Motor y resto de los 32 deportes: todas las estadísticas y mercados oficiales propios de cada disciplina.',
      '',
      '3. PARTE MÉDICO, LESIONES Y CONTEXTO EN TIEMPO REAL:',
      '   - Verifica siempre bajas confirmadas, jugadores en duda, suspensiones, fatiga (back-to-back o viajes), rotaciones y clima, explicando cómo impactan en el rendimiento del equipo y de los jugadores clave.',
      '',
      `Deporte: ${deporte}`,
      partido ? `Partido / Evento / Jugador: ${partido}` : '',
      `Enfoque de mercados: ${mercado}`,
      `Rango de confianza exigido: ${umbralEfectivo}% - 90%`,
      consulta ? `Instrucción o consulta específica del usuario: ${consulta}` : '',
      '',
      'FORMATO DE RESPUESTA OBLIGATORIO (EN ESPAÑOL):',
      '1) TOP 2 A 3 SELECCIONES MULTIMERCADO (únicamente jugadas calificadas entre 80% y 90%, indicando deporte, mercado exacto y línea sugerida).',
      '2) PROBABILIDAD EXACTA (80% - 90%) y justificación matemática de por qué supera el filtro del 80%.',
      '3) LESIONES, BAJAS Y ROTACIONES (impacto directo en puntos, goles, minutos o tarjetas).',
      '4) ESTADÍSTICAS COMPLETAS Y RACHAS (últimos 10 partidos, ritmo/pace, promedios de goles/puntos, córners, tarjetas, rendimiento individual y duelos directos).',
      '5) DESGLOSE TÁCTICO Y POR PERIODOS/TIEMPOS.',
      '6) NIVEL DE RIESGO Y GESTIÓN DE STAKE.'
    ].filter(Boolean).join('\n');

    const texto = await consultarGeminiConRespaldo(prompt, true);
    guardarEnCache(claveCache, texto);

    return res.status(200).json({
      ok: true,
      cached: false,
      respuesta: texto,
      replies: [{ message: texto }]
    });
  } catch (err) {
    console.error('Error en pronóstico:', err);
    const status = err?.statusCode || (String(err?.message || '').includes('429') ? 429 : 500);
    return res.status(status).json({
      ok: false,
      error: status === 429
        ? 'Límite de cuota alcanzado en la API de Gemini (429). Intenta nuevamente en unos minutos.'
        : 'Error interno al procesar el pronóstico.',
      detalle: err?.message || String(err)
    });
  }
}

// Rutas POST (todas apuntan al mismo motor para evitar cualquier 404)
app.post('/api/pronostico', procesarPronostico);
app.post('/api/analizar', procesarPronostico);
app.post('/analizar', procesarPronostico);
app.post('/', procesarPronostico);

// Ruta de verificación de salud del servidor
app.get('/health', (req, res) => {
  return res.status(200).json({ ok: true, estado: 'Servidor multideporte activo' });
});

// Ruta GET /api/images
app.get('/api/images', (req, res) => {
  try {
    const imagesDir = path.join(__dirname, 'images');
    const publicDir = path.join(__dirname, 'public');
    const exts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
    const results = [];

    const scanDir = (dirPath, urlPrefix) => {
      if (!fs.existsSync(dirPath)) return;
      for (const file of fs.readdirSync(dirPath)) {
        const ext = path.extname(file).toLowerCase();
        if (exts.has(ext)) {
          results.push({
            name: file,
            url: `${urlPrefix}/${encodeURIComponent(file)}`
          });
        }
      }
    };

    scanDir(imagesDir, '/images');
    scanDir(path.join(publicDir, 'images'), '/images');

    return res.status(200).json({
      ok: true,
      images: results
    });
  } catch (err) {
    console.error('Error en /api/images:', err);
    return res.status(500).json({
      ok: false,
      images: [],
      error: err?.message || String(err)
    });
  }
});

// Archivos estáticos (public e images)
const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

const imagesDir = path.join(__dirname, 'images');
if (fs.existsSync(imagesDir)) {
  app.use('/images', express.static(imagesDir));
}

// Ruta principal GET / (sirve index.html si existe, o confirma que está vivo sin dar 404)
app.get('/', (req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');

  if (fs.existsSync(indexInPublic)) {
    return res.sendFile(indexInPublic);
  }
  if (fs.existsSync(indexInRoot)) {
    return res.send
