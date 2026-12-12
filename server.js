import express from 'express';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Inicializa el cliente oficial de Gemini usando la variable de entorno en Render
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Historial en memoria para la ruta de consultas recientes
const historialAnalisis = [];

function obtenerFechaHoraColombia() {
  const ahora = new Date();
  const opcionesFecha = {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  };
  const opcionesHora = {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  };
  const fecha = new Intl.DateTimeFormat('es-CO', opcionesFecha).format(ahora);
  const hora = new Intl.DateTimeFormat('es-CO', opcionesHora).format(ahora);
  return { fecha, hora };
}

app.post('/api/pronostico', async (req, res) => {
  try {
    const { deporte, mercado, partido } = req.body;
    const { fecha, hora } = obtenerFechaHoraColombia();

    const filtroDeporte = deporte && deporte.trim() !== ''
      ? `Prioriza el deporte: ${deporte.trim()}, pero si no hay 3 opciones sólidas ahí, completa con los mejores partidos del día de otros deportes.`
      : 'Analiza todos los deportes principales que se jueguen hoy (Fútbol, NBA, NHL, MLB, NFL, Tenis, Voleibol, etc.).';

    const filtroMercado = mercado && mercado.trim() !== ''
      ? `Enfócate principalmente en el mercado: ${mercado.trim()} (siempre a nivel de equipo o partido completo, NUNCA mercados individuales de jugadores).`
      : 'Enfócate en mercados de equipo o partido completo, priorizando líneas de Under (Under de equipo o Under de partido) y victorias directas de alta seguridad.';

    const filtroPartido = partido && partido.trim() !== ''
      ? `El usuario pidió revisar especialmente: "${partido.trim()}". Si este partido aún no ha empezado (mínimo 2 horas antes del inicio en hora de Colombia), inclúyelo como el Pick #1 y busca otros 2 partidos del día que cumplan las reglas. Si ya empezó o ya se jugó, acláralo brevemente y entrega los 3 mejores partidos que aún estén por jugarse hoy.`
      : 'Busca los 3 encuentros más sólidos de toda la jornada de hoy que aún no hayan comenzado.';

    const prompt = `
Eres un analista profesional de apuestas deportivas especializado en estadística avanzada de equipos, control de ritmo y gestión de riesgo.

FECHA Y HORA ACTUAL EN COLOMBIA (UTC-5):
- Fecha de hoy: ${fecha}
- Hora actual en Colombia: ${hora}

INSTRUCCIONES OBLIGATORIAS:
1. Usa la búsqueda web en tiempo real para verificar la programación oficial de HOY (${fecha}).
2. REGLA DE HORARIO ESTRICTA: Selecciona ÚNICAMENTE partidos que se jueguen HOY y que inicien con al menos 2 a 3 horas de antelación respecto a la hora actual de Colombia (${hora}). Está PROHIBIDO incluir partidos que ya terminaron, que estén en vivo o que empiecen en menos de 1 hora.
3. ${filtroDeporte}
4. ${filtroMercado}
5. ${filtroPartido}
6. Entrega EXACTAMENTE 3 PRONÓSTICOS FAVORITOS DEL DÍA.
7. Cada pronóstico debe tener una probabilidad estimada real entre el 70% y el 99% (nunca menos del 70%). Si un partido no alcanza ese nivel de confianza tras auditar bajas, fatiga, calendario y promedios defensivos/ofensivos, descártalo y busca otro.
8. Analiza únicamente rendimiento colectivo de equipos (nunca props o estadísticas individuales de jugadores).

FORMATO DE RESPUESTA (en español, limpio, directo y sin bloques de código):

CARTELERA AUDITADA - ${fecha.toUpperCase()} (Hora consulta: ${hora} COL)

1. [DEPORTE] Equipo A vs Equipo B
- Hora de inicio (Colombia): HH:MM AM/PM
- Pronóstico: [Mercado exacto de equipo o partido]
- Probabilidad estimada: [XX]% (entre 70% y 99%)
- Análisis profundo: [Explicación detallada con promedios recientes, eficiencia defensiva/ofensiva, bajas confirmadas, descanso y por qué la línea tiene valor]

2. [DEPORTE] Equipo C vs Equipo D
- Hora de inicio (Colombia): HH:MM AM/PM
- Pronóstico: [Mercado exacto de equipo o partido]
- Probabilidad estimada: [XX]% (entre 70% y 99%)
- Análisis profundo: [Explicación detallada]

3. [DEPORTE] Equipo E vs Equipo F
- Hora de inicio (Colombia): HH:MM AM/PM
- Pronóstico: [Mercado exacto de equipo o partido]
- Probabilidad estimada: [XX]% (entre 70% y 99%)
- Análisis profundo: [Explicación detallada]
`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
        temperature: 0.3
      }
    });

    const textoResultado = response.text || 'No se pudo generar el análisis en este momento.';

    historialAnalisis.unshift({
      fecha: `${fecha} ${hora}`,
      deporte: deporte || 'Todos los deportes',
      resultado: textoResultado
    });
    if (historialAnalisis.length > 10) historialAnalisis.pop();

    res.json({
      ok: true,
      pronostico: textoResultado,
      resultado: textoResultado,
      analisis: textoResultado
    });
  } catch (error) {
    console.error('Error en /api/pronostico:', error);
    res.status(500).json({
      ok: false,
      error: 'Error al consultar la IA: ' + (error.message || 'Fallo interno del servidor')
    });
  }
});

// Ruta compatible con el botón de consultas/imágenes guardadas
app.get('/api/images', (req, res) => {
  res.json(historialAnalisis);
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en el puerto ${PORT}`);
});
