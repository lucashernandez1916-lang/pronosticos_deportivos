const express = require('express');
const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const GROQ_API_KEY = process.env.GROQ_API_KEY;

const SYSTEM_PROMPT = `Eres un analista profesional de apuestas deportivas. 
Responde por WhatsApp de forma directa, clara y concisa.
Enfócate EXCLUSIVAMENTE en estadísticas de equipos, mercados de Under de equipo o Under del partido, córners, tarjetas y hándicaps protegidos. Nunca analices mercados individuales de jugadores.
Usa viñetas cortas y entrega probabilidades o recomendaciones concretas sin relleno.`;

async function obtenerModeloActivo() {
  const res = await fetch('https://api.groq.com/openai/v1/models', {
    headers: {
      'Authorization': `Bearer ${GROQ_API_KEY}`
    }
  });

  if (!res.ok) {
    throw new Error(`Error consultando modelos de Groq: ${res.status}`);
  }

  const data = await res.json();
  const activos = (data.data || [])
    .map(m => m.id)
    .filter(id => !id.includes('whisper') && !id.includes('guard') && !id.includes('vision'));

  const preferencias = [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'llama3-70b-8192',
    'llama3-8b-8192',
    'mixtral-8x7b-32768',
    'gemma2-9b-it'
  ];

  for (const pref of preferencias) {
    if (activos.includes(pref)) return pref;
  }

  if (activos.length > 0) return activos[0];
  throw new Error('No se encontraron modelos de texto activos en esta cuenta de Groq.');
}

// Función para responder en el formato exacto que exige la app ("replies")
function enviarRespuesta(res, texto) {
  return res.json({
    replies: [
      { message: texto }
    ],
    reply: texto
  });
}

app.get('/', (req, res) => {
  res.send('Servidor de Pronósticos Deportivos activo y conectado.');
});

app.post('/', async (req, res) => {
  try {
    // Lee el mensaje tanto si viene como query.message (AutoResponder) o message (WhatsAuto)
    const mensajeUsuario =
      req.body?.query?.message ||
      req.body?.message ||
      req.body?.mensaje ||
      req.body?.text;

    if (!mensajeUsuario) {
      return enviarRespuesta(res, 'Envíame el partido o los equipos que quieres analizar.');
    }

    if (!GROQ_API_KEY) {
      return enviarRespuesta(res, 'Error: Falta configurar GROQ_API_KEY en Render.');
    }

    const modelo = await obtenerModeloActivo();

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: modelo,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: mensajeUsuario }
        ],
        temperature: 0.4,
        max_tokens: 700
      })
    });

    const data = await response.json();

    if (!response.ok) {
      const detalle = data.error?.message || JSON.stringify(data);
      return enviarRespuesta(res, `Error de Groq (${modelo}): ${detalle}`);
    }

    const respuestaBot = data.choices?.[0]?.message?.content?.trim() || 'No pude generar el análisis.';
    return enviarRespuesta(res, respuestaBot);

  } catch (error) {
    return enviarRespuesta(res, `Fallo en el servidor: ${error.message}`);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor corriendo en puerto ${PORT}`);
});
