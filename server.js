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
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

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

// Extrae texto real sin caer en "[object Object]" aunque venga dentro de objetos anidados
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

// Búsqueda de contexto, lesiones y estadísticas en tiempo real vía DuckDuckGo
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
      .slice(0, 6)
      .map(m => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    return snippets.length ? snippets.join('\n- ') : '';
  } catch (err) {
    console.warn('Aviso DuckDuckGo:', err.message);
    return '';
  }
}

// Rotación de llaves GROQ_API_KEY
function obtenerGroqKeys() {
  const keys = [
    process.env.GROQ_API_KEY,
    process.env.GROQ_API_KEY_1,
    process.env.GROQ_API_KEY_2,
    process.env.GROQ_API_KEY_3
  ].filter(Boolean);
  return [...new Set(keys)];
}

// Consulta directa a Groq API detectando dinámicamente los modelos habilitados en la cuenta
async function consultarGroq(systemPrompt, userPrompt) {
  const apiKeys = obtenerGroqKeys();
  if (apiKeys.length === 0) {
    const err = new Error('Falta configurar GROQ_API_KEY en las variables de entorno de Render.');
    err.statusCode = 500;
    throw err;
  }

  let ultimoError = null;

  for (const apiKey of apiKeys) {
    let modelosDisponibles = [];

    // 1. Consultar lista oficial de modelos activos en tu cuenta de Groq
    try {
      const respMod = await fetch('https://api.groq.com/openai/v1/models', {
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        }
      });
      const dataMod = await respMod.json();
      if (respMod.ok && Array.isArray(dataMod?.data)) {
        modelosDisponibles = dataMod.data
          .filter(m => m && m.active !== false && typeof m.id === 'string')
          .map(m => m.id)
          .filter(id => {
            const l = id.toLowerCase();
            return (l.includes('qwen') || l.includes('llama') || l.includes('gemma') || l.includes('mixtral') || l.includes('deepseek')) &&
              !l.includes('whisper') && !l.includes('guard') && !l.includes('orpheus') && !l.includes('tts') && !l.includes('vision');
          });
      } else {
        ultimoError = new Error(dataMod?.error?.message || `Error consultando modelos Groq (${respMod.status})`);
      }
    } catch (err) {
      ultimoError = err;
    }

    // Prioriza qwen/qwen3-8b si está en la lista de tu cuenta, seguido por el resto de activos
    modelosDisponibles.sort((a, b) => {
      if (a === 'qwen/qwen3-8b') return -1;
      if (b === 'qwen/qwen3-8b') return 1;
      return 0;
    });

    if (modelosDisponibles.length === 0) {
      modelosDisponibles = ['qwen/qwen3-8b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
    }

    console.log('Modelos activos detectados en Groq:', modelosDisponibles.join(', '));

    // 2. Probar cada modelo activo hasta obtener respuesta válida
    for (const modelo of modelosDisponibles) {
      try {
        const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: modelo,
            temperature: 0.3,
            max_tokens: 1400,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt }
            ]
          })
        });

        const data = await response.json();
        if (!response.ok) {
          ultimoError = new Error(data?.error?.message || `Error Groq HTTP ${response.status}`);
          console.warn(`Modelo ${modelo} rechazado: ${ultimoError.message}`);
          continue;
        }

        const textoBruto = data?.choices?.[0]?.message?.content;
        if (textoBruto) {
          const textoLimpio = textoBruto.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
          console.log(`Respuesta exitosa con modelo: ${modelo}`);
          return textoLimpio || textoBruto.trim();
        }
      } catch (err) {
        ultimoError = err;
        console.warn(`Fallo de conexión con ${modelo}:`, err.message);
      }
    }
  }

  throw ultimoError || new Error('No se pudo obtener respuesta de Groq con ninguno de los modelos activos.');
}

// Motor principal de análisis multideporte (32 deportes | Filtro estricto 80% - 90%)
async function procesarPronostico(req, res) {
  try {
    const body = req.body || {};
    const query = req.query || {};

    console.log('Payload recibido:', JSON.stringify({ body, query }));

    const deporte = extraerTexto(body.deporte || query.deporte) || 'Multideporte (32 disciplinas)';
    const partido = extraerTexto(body.partido || body.evento || query.partido || query.evento);
    const mercado = extraerTexto(body.mercado || query.mercado) || 'Todos los mercados (Over/Under, Hándicap, Jugadores, Córners, Tarjetas, Periodos)';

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
        respuesta: enCache,
        text: enCache,
        result: enCache,
        replies: [{ message: enCache }]
      });
    }

    const textoBusqueda = `${deporte} ${partido} ${consulta}`.trim();
    const contextoWeb = await buscarContextoDuckDuckGo(textoBusqueda);

    const systemPrompt = [
      'Eres un analista profesional de élite en apuestas deportivas multideporte con dominio absoluto de los 32 deportes (fútbol, baloncesto/NBA, tenis, hockey hielo/NHL, béisbol/MLB, fútbol americano/NFL, tenis de mesa, voleibol, balonmano, rugby, dardos, eSports, MMA/boxeo, ciclismo, automovilismo/F1, golf, críquet, fútbol sala, bádminton, waterpolo, snooker, etc.).',
      '',
      'REGLAS ESTRICTAS E INQUEBRANTABLES:',
      '1. CANDADO DE PROBABILIDAD (80% A 90% OBLIGATORIO):',
      '   - PROHIBIDO recomendar jugadas o pronósticos con probabilidad menor al 80% (nada de 78%, 75% ni inferiores; eso queda descartado).',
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
      '3. PARTE MÉDICO, LESIONES Y CONTEXTO:',
      '   - Verifica bajas confirmadas, jugadores en duda, suspensiones, fatiga (back-to-back o viajes), rotaciones y clima, explicando cómo impactan en el rendimiento del equipo y de los jugadores clave.',
      '',
      'FORMATO DE RESPUESTA OBLIGATORIO (EN ESPAÑOL):',
      '1) TOP 2 A 3 SELECCIONES MULTIMERCADO (únicamente jugadas calificadas entre 80% y 90%, indicando deporte, mercado exacto y línea sugerida).',
      '2) PROBABILIDAD EXACTA (80% - 90%) y justificación matemática de por qué supera el filtro del 80%.',
      '3) LESIONES, BAJAS Y ROTACIONES (impacto directo en puntos, goles, minutos o tarjetas).',
      '4) ESTADÍSTICAS COMPLETAS Y RACHAS (últimos 10 partidos, ritmo/pace, promedios de goles/puntos, córners, tarjetas, rendimiento individual y duelos directos).',
      '5) DESGLOSE TÁCTICO Y POR PERIODOS/TIEMPOS.',
      '6) NIVEL DE RIESGO Y GESTIÓN DE STAKE.'
    ].join('\n');

    const userPrompt = [
      `Deporte: ${deporte}`,
      partido ? `Partido / Evento / Jugador: ${partido}` : '',
      `Enfoque de mercados: ${mercado}`,
      `Rango de confianza exigido: ${umbralEfectivo}% - 90%`,
      consulta ? `Consulta del usuario: ${consulta}` : '',
      contextoWeb ? `\nDatos recientes encontrados en la web (DuckDuckGo):\n- ${contextoWeb}` : ''
    ].filter(Boolean).join('\n');

    const texto = await consultarGroq(systemPrompt, userPrompt);
    guardarEnCache(claveCache, texto);

    return res.status(200).json({
      ok: true,
      cached: false,
      respuesta: texto,
      text: texto,
      result: texto,
      replies: [{ message: texto }]
    });
  } catch (err) {
    console.error('Error en pronóstico:', err);
    return res.status(500).json({
      ok: false,
      error: 'Error interno al procesar el pronóstico.',
      detalle: err?.message || String(err)
    });
  }
}

// Verificación de salud y limpieza manual de caché
app.get('/health', (req, res) => {
  return res.status(200).json({ ok: true, estado: 'Servidor multideporte Groq activo', cacheItems: cachePronosticos.size });
});

app.get('/clear-cache', (req, res) => {
  cachePronosticos.clear();
  return res.status(200).json({ ok: true, mensaje: 'Caché limpiada correctamente.' });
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
  return res.status(200).send('Servidor multideporte Groq + DuckDuckGo activo (80%-90%).');
});

// ATRÁPALO-TODO UNIVERSAL: Cualquier POST va directo al pronóstico
app.post(/.*/, procesarPronostico);

// Cualquier GET a /api/* con parámetros va directo al pronóstico
app.get(/^\/api\/.*/, (req, res) => {
  if (extraerTexto(req.query)) {
    return procesarPronostico(req, res);
  }
  return res.status(200).json({ ok: true, mensaje: 'Endpoint multideporte listo para recibir POST.' });
});

// Fallback final para navegación web
app.use((req, res) => {
  const indexInPublic = path.join(publicDir, 'index.html');
  const indexInRoot = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexInPublic)) {
    return res.sendFile(indexInPublic);
  }
  if (fs.existsSync(indexInRoot)) {
    return res.sendFile(indexInRoot);
  }
  return res.status(200).send('Servidor multideporte Groq + DuckDuckGo activo (80%-90%).');
});

app.listen(PORT, () => {
  console.log(`Servidor multideporte Groq activo en puerto ${PORT}`);
});
