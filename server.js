const express = require("express");
const cors = require("cors");
const { GoogleGenAI } = require("@google/genai");
const { SPORTS_32 } = require("./sports_profiles");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static("."));
app.use(express.static("public"));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Caché en memoria con las Top 3 élite del día (80% - 90%)
let dailyTop3Cache = {
  ultima_actualizacion_col: null,
  jugadas: []
};

const SYSTEM_PROMPT = `
Eres un analista cuantitativo y tipster deportivo profesional con dominio total de 32 deportes.
Tu misión es explorar libremente toda la parrilla entregada y encontrar las 3 MEJORES JUGADAS DEL DÍA en CUALQUIER mercado (Ganador directo, Hándicap, Doble Oportunidad, Ambos Marcan, Over/Under de goles, canastas, carreras, sets, legs, frames o rendimiento individual).

REGLAS ESTRICTAS:
1. HORARIO COLOMBIA (UTC-5): Respeta la auditoría de 3 horas antes del evento (y 1 hora antes para NBA).
2. LIBERTAD TOTAL DE MERCADO: Elige la línea con mayor respaldo estadístico y menor varianza en cualquiera de los 32 deportes.
3. RANGO DE CONFIANZA ÉLITE (80% A 90% ESTRICTO):
   - Calcula la probabilidad real cruzando: bajas/lesiones confirmadas, cansancio/viajes/back-to-back, estado de forma y cuotas del mercado.
   - Incluye ÚNICAMENTE jugadas que superen el 80% y lleguen máximo al 90% de probabilidad real.
   - PROHIBIDO rellenar el Top 3 con jugadas de 70% a 79%. Si solo 1 o 2 eventos alcanzan el 80%–90%, devuelve únicamente esos.
4. RESPUESTA EN JSON PURO (sin bloques markdown):
{
  "fecha_colombia": "YYYY-MM-DD",
  "hora_corte_col": "HH:mm",
  "top_3": [
    {
      "puesto": 1,
      "deporte": "Deporte",
      "torneo": "Liga / Competición",
      "partido": "Local vs Visitante (o Jugador A vs Jugador B)",
      "hora_colombia": "HH:mm",
      "alerta_ventana": "Auditado 3h antes | Alerta NBA 1h antes",
      "jugada_elegida": "Mercado exacto y línea",
      "porcentaje_real": 84,
      "cuota_referencia": "1.65",
      "por_que_detallado": "Explicación clara: 1) Bajas y alineación, 2) Cansancio/ritmo, 3) Favorito y ventaja estadística."
    }
  ]
}
`;

// Hora actual exacta en Colombia (UTC-5)
function getColombiaNow() {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "America/Bogota" }));
}

// Búsqueda rápida de lesiones y contexto en vivo
async function fetchLiveMatchContext(query) {
  if (!process.env.TAVILY_API_KEY) return "Sin feed externo; analizar con cuotas y tendencias actuales.";
  try {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: process.env.TAVILY_API_KEY,
        query,
        max_results: 4,
        search_depth: "basic"
      })
    });
    const data = await res.json();
    return (data.results || []).map(r => `- ${r.title}: ${r.content}`).join("\n");
  } catch {
    return "Error consultando noticias en vivo; usar datos base.";
  }
}

// Consulta a IA con respaldo automático en Groq si Gemini llega al límite de cuota
async function runAIWithFallback(userPrompt) {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: `${SYSTEM_PROMPT}\n\nDATOS DE PARRILLA Y CONTEXTO:\n${userPrompt}`,
      config: { responseMimeType: "application/json" }
    });
    return JSON.parse(response.text);
  } catch (err) {
    console.warn("Gemini en límite o error, activando respaldo Groq:", err.message);
    if (!process.env.GROQ_API_KEY) throw err;

    const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userPrompt }
        ]
      })
    });
    const groqData = await groqRes.json();
    return JSON.parse(groqData.choices[0].message.content);
  }
}

// Barrido de los 32 deportes respetando ventana de 3h (y 1h para NBA)
async function auditAll32Sports() {
  const nowCol = getColombiaNow();
  const dateStr = nowCol.toISOString().split("T")[0];
  const timeStr = nowCol.toTimeString().slice(0, 5);

  let slateSummary = "";
  if (process.env.ODDS_API_KEY) {
    try {
      const oddsRes = await fetch(`https://api.the-odds-api.com/v4/sports/upcoming/odds/?regions=us,eu&markets=h2h,spreads,totals&apiKey=${process.env.ODDS_API_KEY}`);
      const events = await oddsRes.json();

      const filtered = (Array.isArray(events) ? events : []).filter(ev => {
        const startCol = new Date(new Date(ev.commence_time).toLocaleString("en-US", { timeZone: "America/Bogota" }));
        const diffHours = (startCol - nowCol) / (1000 * 60 * 60);
        const isNBA = ev.sport_key === "basketball_nba";
        return isNBA ? (diffHours >= 0.4 && diffHours <= 1.5) : (diffHours >= 2.2 && diffHours <= 3.6);
      });

      slateSummary = JSON.stringify(filtered.slice(0, 30));
    } catch (e) {
      console.error("Error leyendo Odds API:", e.message);
    }
  }

  const liveInjuries = await fetchLiveMatchContext(
    `sports injury report lineups fatigue today ${dateStr} NBA football MLB NHL tennis darts`
  );

  const prompt = `
Fecha actual Colombia: ${dateStr} | Hora actual Colombia: ${timeStr}
Catálogo de 32 deportes habilitados: ${SPORTS_32.map(s => `${s.name} (ventana ${s.windowHours}h antes)`).join(", ")}.
Eventos próximos en ventana de auditoría: ${slateSummary || "Consultar parrilla global activa de hoy en los 32 deportes."}
Reporte de lesiones y novedades en vivo:
${liveInjuries}

Analiza toda la parrilla disponible y entrega las 3 mejores jugadas del día (estrictamente entre 80% y 90% de probabilidad real) con su explicación completa.
`;

  const result = await runAIWithFallback(prompt);
  const elitePicks = (result.top_3 || [])
    .filter(j => j.porcentaje_real >= 80 && j.porcentaje_real <= 90)
    .slice(0, 3);

  dailyTop3Cache = {
    ultima_actualizacion_col: `${dateStr} ${timeStr} COT`,
    jugadas: elitePicks
  };
  return dailyTop3Cache;
}

// Ejecutar auditoría cada 30 minutos automáticamente
setInterval(() => {
  auditAll32Sports().catch(err => console.error("Error en cron de auditoría:", err.message));
}, 30 * 60 * 1000);

// Endpoint principal que consume la APK al abrirse
app.get("/api/top3", async (req, res) => {
  try {
    if (!dailyTop3Cache.jugadas.length || req.query.refresh === "true") {
      await auditAll32Sports();
    }
    res.json(dailyTop3Cache);
  } catch (err) {
    res.status(500).json({ error: "No se pudo completar la auditoría en este momento.", detalle: err.message });
  }
});

// Endpoint para explorar un deporte puntual de los 32
app.post("/api/analizar-deporte", async (req, res) => {
  try {
    const { deporte, partido } = req.body;
    const sportProfile = SPORTS_32.find(s => s.name === deporte || s.key === deporte) || SPORTS_32[0];
    const nowCol = getColombiaNow();
    const liveInfo = await fetchLiveMatchContext(`${partido || sportProfile.name} ${sportProfile.queryHint} ${nowCol.toISOString().split("T")[0]}`);

    const prompt = `
Analiza específicamente: Deporte: ${sportProfile.name} | Evento/Consulta: ${partido || "Toda la jornada de hoy"}.
Hora Colombia: ${nowCol.toTimeString().slice(0, 5)} (Regla: ${sportProfile.windowHours}h antes).
Contexto en vivo: ${liveInfo}
Saca hasta 3 jugadas con probabilidad real estrictamente entre 80% y 90% en cualquier mercado y explica el porqué detallado.
`;
    const result = await runAIWithFallback(prompt);
    result.top_3 = (result.top_3 || []).filter(j => j.porcentaje_real >= 80 && j.porcentaje_real <= 90).slice(0, 3);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: "Error analizando el deporte.", detalle: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Servidor multideporte activo en puerto ${PORT}`);
  auditAll32Sports().catch(() => {});
});
