const express = require('express');
const app = express();
app.use(express.json());

const GROQ_API_KEY = process.env.GROQ_API_KEY;

// 1. Buscador web en vivo con respaldo automático (sin dependencias externas)
async function buscarEnVivo(consulta) {
  const intentarBusqueda = async (termino) => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);

      const query = encodeURIComponent(termino);
      const url = `https://lite.duckduckgo.com/lite/?q=${query}`;

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept-Language': 'es-CO,es;q=0.9,en;q=0.8'
        },
        body: `q=${query}`,
        signal: controller.signal
      });

      clearTimeout(timeout);
      const html = await response.text();

      const snippets = [];
      const regexSnippet = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;
      let match;

      while ((match = regexSnippet.exec(html)) !== null && snippets.length < 6) {
        const textoLimpio = match[1]
          .replace(/<[^>]+>/g, ' ')
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, '&')
          .replace(/&#x27;/g, "'")
          .replace(/\s+/g, ' ')
          .trim();

        if (textoLimpio.length > 25) {
          snippets.push(`[Dato ${snippets.length + 1}] ${textoLimpio}`);
        }
      }

      return snippets.join('\n');
    } catch (err) {
      return '';
    }
  };

  // Primer intento: búsqueda enfocada en estadísticas y bajas
  let resultados = await intentarBusqueda(`${consulta} estadisticas ultimos partidos bajas hoy`);

  // Segundo intento (respaldo): búsqueda directa si la primera vino vacía
  if (!resultados) {
    resultados = await intentarBusqueda(`${consulta} partidos hoy resultados pronostico`);
  }

  return resultados || 'SIN_DATOS_WEB_EXTERNOS';
}

// 2. Detección automática del mejor modelo con capacidad de razonamiento en Groq
async function obtenerMejorModeloGroq() {
  if (!GROQ_API_KEY) {
    throw new Error('Falta configurar la variable GROQ_API_KEY en Render.');
  }

  const response = await fetch('https://api.groq.com/openai/v1/models', {
    headers: {
      'Authorization': `Bearer ${GROQ_API_KEY}`
    }
  });

  const data = await response.json();
  if (!response.ok || !Array.isArray(data.data)) {
    throw new Error(data.error?.message || 'La llave GROQ_API_KEY en Render es inválida.');
  }

  const modelosChat = data.data
    .map(m => m.id)
    .filter(id =>
      !id.includes('whisper') &&
      !id.includes('guard') &&
      !id.includes('tts') &&
      !id.includes('vision')
    );

  // Prioriza modelos grandes de razonamiento y luego los estándar rápidos
  const prioridad = [
    'llama-3.3-70b',
    'deepseek-r1',
    'qwen',
    'llama-3.1-70b',
    'mixtral',
    'llama-3.1-8b',
    'llama'
  ];

  for (const clave of prioridad) {
    const encontrado = modelosChat.find(id => id.toLowerCase().includes(clave));
    if (encontrado) return encontrado;
  }

  if (modelosChat.length === 0) {
    throw new Error('Tu cuenta de Groq no tiene modelos de texto activos.');
  }

  return modelosChat[0];
}

// 3. Motor de razonamiento y análisis deportivo profesional
async function analizarConRazonamiento(mensajeUsuario, datosWeb) {
  const modeloActivo = await obtenerMejorModeloGroq();
  console.log(`Ejecutando análisis con razonamiento en modelo: ${modeloActivo}`);

  const horaColombia = new Date().toLocaleString('es-CO', {
    timeZone: 'America/Bogota',
    dateStyle: 'full',
    timeStyle: 'short'
  });

  const promptSistema = `Eres un director técnico, analista cuantitativo y apostador profesional especializado EXCLUSIVAMENTE en mercados de EQUIPOS (nunca jugadores individuales): Under de goles/puntos, tiros de esquina, tarjetas y hándicaps protegidos.

FECHA Y HORA ACTUAL EN COLOMBIA: ${horaColombia}.

PROTOCOLO DE RAZONAMIENTO OBLIGATORIO:
1. Analiza internamente antes de responder:
   - Si hay DATOS WEB EN VIVO disponibles, úsalos como prioridad para lesiones, rachas de los últimos 10 juegos, descansos/viajes y horarios.
   - Si el rastreador web devuelve "SIN_DATOS_WEB_EXTERNOS" o datos parciales, NO te detengas ni digas "no tengo información". Aplica tu razonamiento táctico y estadístico sobre el estilo de juego de los equipos, localía, ritmo ofensivo/defensivo y tendencias históricas para entregar el análisis completo.
   - Evalúa siempre el desglose por tiempos, cuartos o periodos, ritmo de posesión, faltas/tarjetas y proyección de tiros de esquina o puntos totales.
2. Sistema de calificación estricta (1% a 99%):
   - 70% a 99%: Selección Fuerte / Top Pick (alta convergencia estadística).
   - Menos de 70%: Ajusta hacia líneas de Under más conservadoras o hándicaps protegidos.
3. Si el usuario pide la cartelera del día o envía varios encuentros, entrega directamente un TOP 3 DE JUGADAS DEL DÍA ordenadas de mayor a menor probabilidad.
4. Prohibido el relleno, saludos largos o disculpas. Entrega la lectura limpia y directa en español con esta estructura:

🏟️ *PARTIDO / LIGA* (Hora Colombia si aplica)
📊 *PROBABILIDAD:* XX%
🎯 *MERCADO RECOMENDADO:* (Ej. Under 2.5 goles / Under 216.5 pts / Hándicap +1.5 / Under córners)
🧠 *RAZONAMIENTO CLAVE:*
• Punto 1 (Ritmo, goles/puntos y tendencia últimos 10 juegos)
• Punto 2 (Factor táctico, localía, desgaste o bajas)
• Punto 3 (Desglose por tiempos/cuartos y control de riesgo)`;

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${GROQ_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: modeloActivo,
      temperature: 0.25,
      max_tokens: 1200,
      messages: [
        { role: 'system', content: promptSistema },
        {
          role: 'user',
          content: `CONSULTA DEL USUARIO:\n${mensajeUsuario}\n\nRASTREO WEB EN VIVO:\n${datosWeb}`
        }
      ]
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error?.message || 'Error en la API de Groq');
  }

  let respuestaFinal = data.choices[0].message.content || '';

  // Limpia bloques internos <think>...</think> por si Groq elige un modelo razonador tipo DeepSeek/Qwen
  respuestaFinal = respuestaFinal.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  return respuestaFinal;
}

// Ruta de estado para verificar en navegador
app.get('/', (req, res) => {
  res.send('Servidor Deportivo Activo: Buscador Respaldado + Razonamiento Cuantitativo Groq');
});

// Controlador principal para AutoResponder y pruebas HTTP
const manejarConsulta = async (req, res) => {
  try {
    const mensaje = req.body?.query?.message || req.body?.message || req.body?.text || req.query?.q;

    if (!mensaje) {
      return res.status(400).json({ error: 'Envía el partido o consulta en el mensaje.' });
    }

    const datosWeb = await buscarEnVivo(mensaje);
    const analisis = await analizarConRazonamiento(mensaje, datosWeb);

    return res.json({
      replies: [{ message: analisis }],
      reply: analisis
    });
  } catch (error) {
    console.error('Error general:', error.message);
    return res.status(500).json({
      replies: [{ message: `⚠️ Error del servidor: ${error.message}` }],
      error: error.message
    });
  }
};

app.post('/webhook', manejarConsulta);
app.post('/analizar', manejarConsulta);
app.get('/analizar', manejarConsulta);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Bot deportivo con razonamiento escuchando en puerto ${PORT}`);
});
// FIN DEL ARCHIVO
