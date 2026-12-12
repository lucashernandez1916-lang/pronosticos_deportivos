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

// 3. FUNCIÓN CENTRAL DE ANÁLISIS CON GOOGLE GEMINI 3.5 + BÚSQUEDA EN TIEMPO REAL
async function generarPronosticoGemini(deporte, mercado) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    throw new Error('Falta la variable GEMINI_API_KEY en Render.');
  }

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  // Fecha actual en hora de Colombia (UTC-5)
  const fechaHoy = new Date().toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const prompt = `Hoy es ${fechaHoy}. Eres un analista estadístico deportivo profesional de élite.
Usa obligatoriamente la búsqueda en Google para consultar los partidos oficiales REALES que se juegan HOY (${fechaHoy}) en ${deporte}.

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

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [{ text: prompt }]
        }
      ],
      tools: [
        {
          google_search: {}
        }
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json'
      }
    })
  });

  if (!response.ok) {
    const errorDetalle = await response.text();
    throw new Error(`Error de Gemini (${response.status}): ${errorDetalle}`);
  }

  const data = await response.json();
  const textoRespuesta = data?.candidates?.[0]?.content?.parts?.[0]?.text;

  if (!textoRespuesta) {
    throw new Error('Gemini no devolvió contenido en la respuesta.');
  }

  const jsonLimpio = textoRespuesta.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(jsonLimpio);
}

// 4. RUTAS DE LA API (Soporta POST y GET para compatibilidad total con tu frontend)
const manejarPeticionPronostico = async (req, res) => {
  try {
    const deporte = req.body.deporte || req.query.deporte || 'Fútbol';
    const mercado = req.body.mercado || req.query.mercado || 'Ganador / Goles';

    console.log(`[CONSULTA GEMINI 3.5 REALTIME] Deporte: ${deporte} | Mercado: ${mercado}`);
    const resultado = await generarPronosticoGemini(deporte, mercado);

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('[ERROR GEMINI]:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Error al generar pronóstico con Gemini'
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
    estado: 'Servidor activo conectado a Gemini 3.5 con búsqueda web',
    modelo: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
    llaveConfigurada: Boolean(process.env.GEMINI_API_KEY)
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
  console.log(`Servidor corriendo en el puerto ${PORT} usando modelo ${process.env.GEMINI_MODEL || 'gemini-3.5-flash'}`);
});
