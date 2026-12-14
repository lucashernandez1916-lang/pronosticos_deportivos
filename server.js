const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. MIDDLEWARES GLOBALES
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 2. ARCHIVOS ESTÁTICOS DE LA INTERFAZ WEB
app.use(express.static(path.join(__dirname, 'public')));

// 3. CACHÉ EN MEMORIA (30 MINUTOS)
const cache = new Map();

// Obtiene todas las llaves configuradas en Render para rotar si una da 429
const getApiKeys = () => {
  const keys = [];
  if (process.env.GEMINI_API_KEY) keys.push(process.env.GEMINI_API_KEY.trim());
  if (process.env.GEMINI_API_KEY_2) keys.push(process.env.GEMINI_API_KEY_2.trim());
  if (process.env.GEMINI_API_KEY_3) keys.push(process.env.GEMINI_API_KEY_3.trim());
  return keys;
};

async function llamarGeminiConReintento(deporte, mercado, intentarConBusqueda = true) {
  const keys = getApiKeys();

  if (keys.length === 0) {
    throw new Error('No hay ninguna variable GEMINI_API_KEY configurada en Render.');
  }

  // Fecha actual en hora de Colombia (UTC-5)
  const fechaHoy = new Date().toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const prompt = `Hoy es ${fechaHoy}. Eres un analista estadístico deportivo profesional de élite.
Consulta los partidos oficiales REALES que se juegan HOY (${fechaHoy}) en ${deporte}.

REGLAS ESTRICTAS:
1. PROHIBIDO inventar, suponer o mezclar partidos de otros días. Si hoy no hay 3 partidos oficiales en ${deporte}, incluye únicamente los que realmente se jueguen hoy (o indica "Sin más partidos oficiales hoy" en los espacios restantes).
2. Incluye la hora aproximada del partido (hora Colombia) y la liga/torneo real.
3. Enfoca el análisis en el mercado: ${mercado}.

Responde ÚNICAMENTE con un objeto JSON válido, sin bloques de código markdown ni texto adicional, respetando esta estructura exacta:
{
  "ok": true,
  "fecha": "${fechaHoy}",
  "deporte": "${deporte}",
  "mercado": "${mercado}",
  "jugadas": [
    {
      "evento": "Equipo A vs Equipo B (Liga - Hora COL)",
      "seleccion": "Pronóstico exacto",
      "cuota_estimada": "1.85",
      "analisis": "Explicación estadística real basada en actualidad y bajas"
    },
    {
      "evento": "Equipo C vs Equipo D (Liga - Hora COL)",
      "seleccion": "Pronóstico exacto",
      "cuota_estimada": "1.90",
      "analisis": "Explicación estadística real basada en actualidad y bajas"
    },
    {
      "evento": "Equipo E vs Equipo F (Liga - Hora COL)",
      "seleccion": "Pronóstico exacto",
      "cuota_estimada": "1.80",
      "analisis": "Explicación estadística real basada en actualidad y bajas"
    }
  ]
}`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

  for (let i = 0; i < keys.length; i++) {
    const apiKey = keys[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json'
      }
    };

    if (intentarConBusqueda) {
      payload.tools = [{ google_search: {} }];
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (response.status === 429) {
        console.warn(`[QUOTA 429] Llave #${i + 1} agotada (búsqueda=${intentarConBusqueda}). Probando siguiente...`);
        continue;
      }

      if (!response.ok) {
        const errorDetalle = await response.text();
        console.warn(`[ERROR HTTP ${response.status}] Llave #${i + 1}: ${errorDetalle}`);
        continue;
      }

      const data = await response.json();
      const textoRespuesta = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!textoRespuesta) {
        console.warn(`[VACÍO] Llave #${i + 1} no devolvió texto.`);
        continue;
      }

      const jsonLimpio = textoRespuesta.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      return JSON.parse(jsonLimpio);
    } catch (error) {
      console.warn(`[EXCEPCIÓN] Llave #${i + 1}: ${error.message}`);
    }
  }

  // Si fallaron todas las llaves con búsqueda web activa, reintenta sin búsqueda para evitar el bloqueo 429
  if (intentarConBusqueda) {
    console.warn('[RESPALDO ANTI-429] Reintentando sin herramienta google_search...');
    return llamarGeminiConReintento(deporte, mercado, false);
  }

  throw new Error('Todas las llaves de API superaron la cuota (429). Agrega una nueva llave en Render (GEMINI_API_KEY_2) o espera el reinicio diario.');
}

// 4. RUTAS DE LA API CON CACHÉ EN MEMORIA
const manejarPeticionPronostico = async (req, res) => {
  try {
    const deporte = req.body.deporte || req.query.deporte || 'Fútbol';
    const mercado = req.body.mercado || req.query.mercado || 'Under / Goles';
    const fechaClave = new Date().toLocaleDateString('es-CO', { timeZone: 'America/Bogota' });
    const cacheKey = `${fechaClave}_${deporte}_${mercado}`.toLowerCase();
    const ahora = Date.now();

    if (cache.has(cacheKey)) {
      const entradaCache = cache.get(cacheKey);
      if (ahora < entradaCache.expiresAt) {
        console.log(`[CACHÉ HIT] Sirviendo pronóstico guardado: ${deporte} | ${mercado}`);
        return res.status(200).json(entradaCache.data);
      }
    }

    console.log(`[CONSULTA GEMINI] Deporte: ${deporte} | Mercado: ${mercado}`);
    const resultado = await llamarGeminiConReintento(deporte, mercado, true);

    // Guarda en memoria por 30 minutos
    cache.set(cacheKey, {
      expiresAt: ahora + 30 * 60 * 1000,
      data: resultado
    });

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('[ERROR FINAL]:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Error al generar pronóstico'
    });
  }
};

app.post('/api/pronostico', manejarPeticionPronostico);
app.get('/api/pronostico', manejarPeticionPronostico);
app.post('/pronostico', manejarPeticionPronostico);
app.post('/consultar', manejarPeticionPronostico);

// 5. RUTA DE VERIFICACIÓN DE SALUD
app.get('/api/health', (req, res) => {
  res.status(200).json({
    ok: true,
    estado: 'Servidor activo con caché y rotación anti-429',
    modelo: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
    totalLlaves: getApiKeys().length
  });
});

// 6. BLINDAJE ANTI-HTML PARA RUTAS API INEXISTENTES
app.use('/api/*', (req, res) => {
  res.status(404).json({
    ok: false,
    error: `La ruta ${req.originalUrl} no existe.`
  });
});

// 7. COMODÍN FINAL PARA LA INTERFAZ WEB
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 8. ARRANQUE DEL SERVIDOR
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en el puerto ${PORT} | Llaves activas: ${getApiKeys().length}`);
});
