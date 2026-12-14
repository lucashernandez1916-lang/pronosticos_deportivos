const express = require("express");
const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const GROQ_API_KEY = (process.env.GROQ_API_KEY || "").trim();
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MODELO_GROQ = "llama-3.3-70b-versatile";

// Memoria temporal por usuario (guarda los últimos 8 mensajes de cada chat)
const historialConversaciones = {};

const SYSTEM_PROMPT = `Eres un analista profesional experto en estadísticas deportivas enfocado exclusivamente en mercados de Under de equipos, Under de partido, córners, tarjetas y hándicaps protegidos across NBA, fútbol, NHL, MLB, NFL, tenis, voleibol y rugby.
Reglas clave:
- Enfócate únicamente en estadísticas de equipos y partidos (nunca en props de jugadores).
- Sé directo, claro, con datos concretos y sin relleno innecesario.
- Responde siempre en español.`;

// Función principal que procesa los mensajes entrantes de WhatsApp (AutoResponder / WhatAuto)
async function procesarWebhook(req, res) {
  try {
    const data = req.body || {};
    const query = data.query || {};
    const mensajeUsuario = query.message || data.message || "";
    const remitente = query.sender || data.sender || "usuario_general";

    if (!mensajeUsuario || !mensajeUsuario.trim()) {
      return res.json({ replies: [] });
    }

    if (!GROQ_API_KEY) {
      return res.json({
        replies: [{ message: "⚠️ Falta configurar la variable GROQ_API_KEY en Render." }]
      });
    }

    if (!historialConversaciones[remitente]) {
      historialConversaciones[remitente] = [];
    }

    historialConversaciones[remitente].push({
      role: "user",
      content: mensajeUsuario.trim()
    });

    // Mantener solo los últimos 8 mensajes para mayor velocidad y ahorro de tokens
    if (historialConversaciones[remitente].length > 8) {
      historialConversaciones[remitente] = historialConversaciones[remitente].slice(-8);
    }

    const mensajesEnvio = [
      { role: "system", content: SYSTEM_PROMPT },
      ...historialConversaciones[remitente]
    ];

    const response = await fetch(GROQ_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${GROQ_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODELO_GROQ,
        messages: mensajesEnvio,
        temperature: 0.3,
        max_tokens: 1024
      })
    });

    const resultado = await response.json();

    if (!response.ok) {
      const errorMsg = resultado.error?.message || "Error desconocido en Groq";
      return res.json({
        replies: [{ message: `⚠️ Error de Groq: ${errorMsg}` }]
      });
    }

    const respuestaIA = resultado.choices[0].message.content.trim();

    historialConversaciones[remitente].push({
      role: "assistant",
      content: respuestaIA
    });

    return res.json({
      replies: [{ message: respuestaIA }]
    });
  } catch (error) {
    return res.json({
      replies: [{ message: `⚠️ Error en el servidor: ${error.message}` }]
    });
  }
}

// Ruta de verificación de estado (para UptimeRobot y probar en el navegador)
app.get("/", (req, res) => {
  res.json({
    status: "online",
    motor: MODELO_GROQ,
    api_configurada: Boolean(GROQ_API_KEY)
  });
});

// Acepta peticiones POST tanto en la raíz "/" como en "/webhook" para emparejarse automático
app.post("/", procesarWebhook);
app.post("/webhook", procesarWebhook);

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor activo en puerto ${PORT} conectado a ${MODELO_GROQ}`);
});

