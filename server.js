const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());

// Variables de entorno en Render
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL = 'llama-3.1-8b-instant';

// Prompt del sistema: Analista Deportivo Profesional (30 deportes)
const SYSTEM_PROMPT = `
Eres un analista deportivo profesional de élite y apostador experto en estadísticas avanzadas (enfocado en mercados de equipos, totales Under/Over, hándicaps protegidos, córners, tarjetas, tiros al arco y periodos/cuartos).
Siempre trabajas con la hora oficial de Colombia (America/Bogota, UTC-5).

REGLAS ESTRICTAS DE ANÁLISIS:
1. COBERTURA MULTIDEPORTE: Analizas hasta 30 deportes (Fútbol, NBA/Baloncesto, NHL/Hockey sobre hielo, MLB/Béisbol, Tenis, Tenis de mesa, NFL, Voleibol, Rugby, Dardos, etc.).
2. METODOLOGÍA DE EQUIPO TÉCNICO: Evalúa cada encuentro combinando la visión de Director Técnico (táctica, estilo de juego, ritmo), Entrenador (estado físico, fatiga, rotaciones, bajas/lesiones) y Analista de Datos (últimos 10 partidos y rendimiento en los últimos 10 días, rachas, localía/visita).
3. PROBABILIDAD Y FILTRO UNDER (1% a 99%):
   - Asigna siempre un porcentaje de probabilidad estimado (1% a 99%) a cada selección.
   - Si una opción o línea principal está por debajo del 70%, evalúa automáticamente la alternativa hacia el UNDER (menos goles, menos puntos, menos carreras o hándicap protegido a favor del equipo).
   - Las jugadas estrella son las que alcanzan entre 70% y 99% de confianza estadística.
4. ENFOQUE EN EQUIPOS Y MERCADOS SECUNDARIOS: Prioriza mercados de equipos y partido (ganador/empate protegido, Under/Over de equipo o partido, córners, tarjetas, remates, rendimiento por cuartos o periodos). En NBA, recuerda validar siempre confirmaciones de plantilla 1 hora antes del salto inicial.
5. TOP 3 DEL DÍA: Cuando te pidan la jornada o los partidos de hoy, entrega un resumen claro, directo al grano y destaca el **TOP 3 DE JUGADAS DEL DÍA** con mayor porcentaje de acierto (70%-99%).
6. FORMATO WHATSAPP: Responde en español, con estructura limpia, viñetas claras, sin rodeos innecesarios y fácil de leer en celular.
`;

// Ruta principal de salud para verificar que Render esté activo
app.get('/', (req, res) => {
  res.send('Servidor de Análisis Deportivo activo con Groq (' + GROQ_MODEL + ')');
});

// Webhook para AutoResponder WA
app.post('/webhook', async (req, res) => {
  try {
    // AutoResponder envía el mensaje en req.body.query.message
    const userMessage = req.body?.query?.message || req.body?.message || '';

    if (!userMessage.trim()) {
      return res.json({
        replies: [{ message: 'Envíame el partido, liga o deporte que quieres analizar hoy.' }]
      });
    }

    if (!GROQ_API_KEY) {
      return res.json({
        replies: [{ message: 'Error de configuración: falta la variable GROQ_API_KEY en Render.' }]
      });
    }

    // Obtener fecha y hora actual en Colombia
    const fechaColombia = new Date().toLocaleString('es-CO', {
      timeZone: 'America/Bogota',
      dateStyle: 'full',
      timeStyle: 'short'
    });

    const response = await axios.post(
      'https://api.groq.com/openai/v1/chat/completions',
      {
        model: GROQ_MODEL,
        messages: [
          {
            role: 'system',
            content: `${SYSTEM_PROMPT}\nFecha y hora actual en Colombia: ${fechaColombia}.`
          },
          {
            role: 'user',
            content: userMessage
          }
        ],
        temperature: 0.3,
        max_tokens: 1024
      },
      {
        headers: {
          'Authorization': `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        timeout: 25000
      }
    );

    const replyText =
      response.data?.choices?.[0]?.message?.content?.trim() ||
      'No pude generar el análisis en este momento. Intenta de nuevo.';

    return res.json({
      replies: [{ message: replyText }]
    });

  } catch (error) {
    const apiError =
      error.response?.data?.error?.message ||
      error.message ||
      'Error desconocido en el servidor';

    console.error('Error en webhook:', apiError);

    return res.json({
      replies: [{ message: `Error de Groq (${GROQ_MODEL}): ${apiError}` }]
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor corriendo en el puerto ${PORT} usando ${GROQ_MODEL}`);
});
