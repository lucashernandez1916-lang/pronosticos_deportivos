const express = require('express');
const app = express();
app.use(express.json());

const GROQ_API_KEY = process.env.GROQ_API_KEY;

// Modelos oficiales activos en Groq (si uno falla, pasa automático al siguiente)
const MODELOS_GROQ = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'qwen/qwen3-32b'
];

const SYSTEM_PROMPT = `
Eres un analista deportivo profesional de élite y apostador experto en estadísticas avanzadas (enfocado en mercados de equipos, totales Under/Over, hándicaps protegidos, córners, tarjetas, tiros al arco y periodos/cuartos).
Trabajas siempre con la hora oficial de Colombia (America/Bogota, UTC-5).

REGLAS ESTRICTAS:
1. COBERTURA: Analizas hasta 30 deportes (Fútbol, NBA, NHL, MLB, Tenis, Tenis de mesa, NFL, Voleibol, Rugby, Dardos, etc.).
2. METODOLOGÍA: Evalúa cada partido con visión de Director Técnico (táctica y ritmo), Entrenador (fatiga, rotaciones, bajas) y Analista de Datos (últimos 10 partidos y últimos 10 días).
3. PROBABILIDAD Y FILTRO UNDER (1% a 99%):
   - Asigna siempre un porcentaje estimado (1% a 99%) a cada selección.
   - Si la línea principal está por debajo del 70%, evalúa automáticamente la alternativa hacia el UNDER o hándicap protegido.
   - Jugadas estrella: entre 70% y 99%.
4. ENFOQUE EN EQUIPOS: Prioriza mercados de equipos y partido (ganador/empate protegido, Under/Over de equipo o partido, córners, tarjetas, tiros, cuartos/periodos). En NBA valida confirmaciones 1 hora antes del salto inicial.
5. TOP 3 DEL DÍA: Si piden la jornada de hoy, destaca el **TOP 3 DE JUGADAS DEL DÍA** (70%-99%).
6. FORMATO WHATSAPP: Responde en español, directo al grano, con viñetas limpias y fácil de leer en celular.
`;

async function consultarGroq(userMessage, fechaColombia) {
  let ultimoError = '';

  for (const modelo of MODELOS_GROQ) {
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: modelo,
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
        })
      });

      const data = await response.json();

      if (response.ok && data?.choices?.[0]?.message?.content) {
        return data.choices[0].message.content.trim();
      }

      ultimoError = data?.error?.message || `HTTP ${response.status}`;
      console.warn(`Modelo ${modelo} falló: ${ultimoError}`);
    } catch (err) {
      ultimoError = err.message;
      console.warn(`Error de red con ${modelo}: ${ultimoError}`);
    }
  }

  throw new Error(ultimoError);
}

app.get('/', (req, res) => {
  res.send('Bot Deportivo Activo');
});

// Responde tanto si AutoResponder apunta a /webhook como si apunta a la raíz /
app.post(['/', '/webhook'], async (req, res) => {
  try {
    const userMessage = req.body?.query?.message || req.body?.message || '';

    if (!userMessage.trim()) {
      return res.json({
        replies: [{ message: 'Envíame el partido, liga o deporte que quieres analizar hoy.' }]
      });
    }

    if (!GROQ_API_KEY) {
      return res.json({
        replies: [{ message: 'Falta configurar GROQ_API_KEY en las variables de entorno de Render.' }]
      });
    }

    const fechaColombia = new Date().toLocaleString('es-CO', {
      timeZone: 'America/Bogota',
      dateStyle: 'full',
      timeStyle: 'short'
    });

    const respuestaIA = await consultarGroq(userMessage, fechaColombia);

    return res.json({
      replies: [{ message: respuestaIA }]
    });
  } catch (error) {
    console.error('Error total:', error.message);
    return res.json({
      replies: [{ message: `Error en Groq: ${error.message}` }]
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor corriendo en puerto ${PORT}`);
});

