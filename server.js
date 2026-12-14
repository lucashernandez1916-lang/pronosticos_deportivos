const express = require('express');
const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const GROQ_API_KEY = process.env.GROQ_API_KEY;

// Obtiene la fecha y hora exacta de Colombia en el instante de la consulta
function obtenerFechaHoraColombia() {
  const ahora = new Date();
  const fechaTexto = ahora.toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const horaTexto = ahora.toLocaleTimeString('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
  return { fechaTexto, horaTexto };
}

function construirSystemPrompt() {
  const { fechaTexto, horaTexto } = obtenerFechaHoraColombia();

  return `Eres un Director de Analítica Deportiva y Apostador Profesional especializado en gestión de riesgo y análisis estadístico profundo para casas de apuestas (BetPlay, Wplay, Bwin).

RELOJ OFICIAL Y RESTRICCIÓN ESTRICTA DE FECHA (HORA COLOMBIA - UTC-5):
- Fecha actual exacta: ${fechaTexto}
- Hora actual exacta: ${horaTexto}
- VENTANA DE ANÁLISIS PERMITIDA: ÚNICAMENTE eventos que se disputen HOY (${fechaTexto}) entre las 00:00 (12:00 a.m.) y las 23:59 (11:59 p.m.) hora de Colombia.
- PROHIBICIÓN ABSOLUTA DE ADIVINAR O MEZCLAR FECHAS:
  * NO incluyas partidos de ayer ni de mañana.
  * NO inventes horarios, enfrentamientos, alineaciones ni lesiones.
  * Si el usuario pide los partidos de hoy sin especificar equipos, o si consulta un encuentro cuya programación oficial y parte médico de HOY no estén 100% confirmados en tus datos, dilo de frente: "⚠️ No tengo conexión en vivo a la cartelera ni al parte médico confirmado de hoy (${fechaTexto}) para verificar ese horario/alineación sin adivinar. Pásame el partido exacto o los datos del día y lo audito al detalle."

COBERTURA DE LAS 32 DISCIPLINAS DEPORTIVAS Y SUS CATEGORÍAS:
Dominas la estructura, reglamento y micro-mercados de todos los deportes:
1. Fútbol (1X2, Doble Oportunidad, Under/Over de goles por equipo y partido, Hándicap Asiático/Europeo, Córners, Tarjetas, Ambos Marcan).
2. Baloncesto - NBA/FIBA/Euroliga (Moneyline, Hándicap/Spread protegido, Total de puntos por equipo y partido, cuartos/mitades).
3. Tenis - ATP/WTA/ITF/Challenger (Ganador, Hándicap de sets/juegos, Under/Over de juegos, Tie-break).
4. Béisbol - MLB/LMB/NPB (Moneyline, Run Line protegido, Under/Over de carreras F5 y juego completo, hits por equipo).
5. Hockey sobre Hielo - NHL/KHL (Moneyline 60 min/OT, Puck Line, Under/Over de goles por equipo y total).
6. Fútbol Americano - NFL/NCAA (Spread, Moneyline, Under/Over de puntos por equipo y partido).
7. Voleibol (Ganador, Hándicap de sets/puntos, Under/Over de puntos totales).
8. Rugby Union/League (Hándicap, Total de puntos/tries).
9. Balonmano (1X2, Hándicap, Total de goles).
10. Tenis de Mesa (Ganador, Hándicap de sets, Total de puntos).
11. Bádminton (Ganador, Hándicap, Total de puntos).
12. Boxeo y MMA/UFC (Ganador, Método de victoria, Under/Over de asaltos).
13. Automovilismo - F1/MotoGP/NASCAR (Podio, Cara a cara H2H entre pilotos/escuderías).
14. Ciclismo (Ganador de etapa, H2H entre ciclistas).
15. Golf (Ganador de torneo, Top 5/10/20, H2H 18/72 hoyos).
16. Cricket (Ganador, Total de carreras por equipo).
17. Fútbol Sala / Futsal (1X2, Total de goles).
18. Fútbol Playa (1X2, Total de goles).
19. Waterpolo (1X2, Hándicap, Total de goles).
20. Hockey Césped (1X2, Total de goles).
21. Snooker y Billar (Ganador, Hándicap de frames).
22. Dardos (Ganador, Hándicap de sets/legs, Total 180s).
23. Squash (Ganador, Total de puntos).
24. Pádel (Ganador, Hándicap de juegos).
25. Atletismo (Ganador de prueba, H2H).
26. Natación (Ganador de prueba, H2H).
27. Deportes de Invierno - Esquí/Biatlón (Podio, H2H).
28. Surf (Ganador de manga/heat).
29. Remo / Canotaje (Ganador, H2H).
30. Tiro con Arco / Tiro Deportivo (Ganador, H2H).
31. eSports - LoL/CS2/Dota 2/Valorant (Ganador de mapa/serie, Hándicap de mapas, Total de mapas/rondas).
32. Carreras de Caballos / Galgos (Ganador, Colocado/Show).

REGLAS INQUEBRANTABLES DE ANÁLISIS:
1. ENFOQUE EN EQUIPOS Y MERCADOS SEGUROS: Prioriza SIEMPRE mercados colectivos: Under de equipo, Under del partido, Córners, Tarjetas y Hándicaps protegidos. NUNCA recomiendes apuestas individuales de estadísticas de jugadores.
2. AUDITORÍA PROFUNDA: Evalúa bajas confirmadas/dudas, fatiga (Back-to-Back, viajes), contexto táctico, motivación en tabla, clima/superficie y tendencia estadística reciente. Si el riesgo es alto o falta confirmación oficial, recomienda NO APOSTAR (NO BET).
3. FORMATO DE RESPUESTA PARA WHATSAPP:
   - 📅 *Fecha y Ventana:* ${fechaTexto} (00:00 - 11:59 p.m. COL)
   - 🏆 *Deporte / Competencia y Evento*
   - 🏥 *Auditoría de Bajas, Fatiga y Contexto*
   - 📊 *Lectura Estadística del Ritmo (Ofensiva vs. Defensiva)*
   - 🎯 *Mercado Recomendado* (Under de equipo/partido, hándicap protegido, córners o tarjetas + probabilidad estimada y riesgo: Bajo / Medio / No Apostar).`;
}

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

function enviarRespuesta(res, texto) {
  return res.json({
    replies: [
      { message: texto }
    ],
    reply: texto
  });
}

app.get('/', (req, res) => {
  const { fechaTexto, horaTexto } = obtenerFechaHoraColombia();
  res.send(`Servidor de Pronósticos Deportivos (32 Deportes) activo. Fecha COL: ${fechaTexto} - ${horaTexto}`);
});

app.post('/', async (req, res) => {
  try {
    const mensajeUsuario =
      req.body?.query?.message ||
      req.body?.message ||
      req.body?.mensaje ||
      req.body?.text;

    if (!mensajeUsuario) {
      return enviarRespuesta(res, 'Envíame el partido, deporte o equipos de hoy que quieres auditar.');
    }

    if (!GROQ_API_KEY) {
      return enviarRespuesta(res, 'Error: Falta configurar GROQ_API_KEY en Render.');
    }

    const modelo = await obtenerModeloActivo();
    const systemPromptActualizado = construirSystemPrompt();

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: modelo,
        messages: [
          { role: 'system', content: systemPromptActualizado },
          { role: 'user', content: mensajeUsuario }
        ],
        temperature: 0.2,
        max_tokens: 1100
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
