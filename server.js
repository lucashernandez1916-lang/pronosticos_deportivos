const express = require("express");
const path = require("path");
const fs = require("fs");
const { GoogleGenAI } = require("@google/genai");

const app = express();
const PORT = process.env.PORT || 3000;

// Inicializa Gemini con la variable de entorno configurada en Render
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

app.use(express.json());

// Carpeta pública para imágenes y recursos estáticos (ej. /public/agente-deportivo.jpg)
const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));

// Instrucciones del agente deportivo
const SYSTEM_INSTRUCTION = `
Eres un agente analista deportivo profesional y directo.
Reglas clave de análisis:
1. Analiza equipos, rendimiento reciente, calendario/fatiga, bajas y contexto del partido por encima de narrativas individuales sueltas.
2. Prioriza la lectura de mercados Under y líneas conservadoras cuando los datos lo respalden, y nunca fuerces un pronóstico si el partido no ofrece ventaja clara.
3. Responde en español, de forma clara, estructurada y práctica para consulta rápida.
`;

// Endpoint para listar imágenes disponibles en /public
app.get("/api/images", (req, res) => {
  try {
    if (!fs.existsSync(publicDir)) {
      return res.json({ images: [] });
    }
    const files = fs.readdirSync(publicDir).filter((file) =>
      /\.(png|jpe?g|webp|gif)$/i.test(file)
    );
    const images = files.map((file) => ({
      name: file,
      url: `/${file}`,
    }));
    res.json({ images });
  } catch (err) {
    res.status(500).json({ error: "No se pudieron listar las imágenes" });
  }
});

// Endpoint principal del agente deportivo
app.post("/api/pronostico", async (req, res) => {
  try {
    const { consulta, partido, deporte, mercado } = req.body || {};
    const promptUsuario =
      consulta ||
      `Analiza el encuentro: ${partido || "partido no especificado"} | Deporte: ${
        deporte || "general"
      } | Enfoque/Mercado: ${mercado || "análisis general y Under"}`;

    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        ok: false,
        error: "Falta configurar GEMINI_API_KEY en las variables de entorno.",
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: promptUsuario,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        temperature: 0.3,
      },
    });

    res.json({
      ok: true,
      respuesta: response.text,
    });
  } catch (error) {
    console.error("Error en /api/pronostico:", error);
    res.status(500).json({
      ok: false,
      error: "Error al consultar el modelo de Gemini",
      detalle: error.message,
    });
  }
});

// Vista simple de estado y prueba rápida en el navegador
app.get("/", (req, res) => {
  res.send(`
    <!doctype html>
    <html lang="es">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Agente Deportivo - Pronósticos</title>
      <style>
        body { font-family: Arial, sans-serif; max-width: 760px; margin: 30px auto; padding: 0 16px; background: #111; color: #f4f4f4; }
        textarea, input, button { width: 100%; padding: 10px; margin-top: 8px; border-radius: 6px; border: 1px solid #333; background: #1e1e1e; color: #fff; box-sizing: border-box; }
        button { background: #16a34a; border: none; font-weight: bold; cursor: pointer; }
        button:hover { background: #15803d; }
        pre { white-space: pre-wrap; background: #18181b; padding: 14px; border-radius: 8px; border: 1px solid #27272a; margin-top: 16px; }
        .galeria { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
        .galeria img { max-width: 180px; border-radius: 6px; border: 1px solid #333; }
      </style>
    </head>
    <body>
      <h2>Agente Deportivo — Servidor Activo</h2>
      <p>Sube tus imágenes a la carpeta <code>public/</code> en GitHub para servirlas automáticamente.</p>
      <div class="galeria" id="galeria"></div>

      <form id="formPronostico">
        <label>Partido / Encuentro o consulta:</label>
        <input type="text" id="partido" placeholder="Ej: Atlético Bucaramanga vs Independiente Santa Fe - Liga BetPlay" required />
        <label>Enfoque o mercado (opcional):</label>
        <input type="text" id="mercado" placeholder="Ej: Análisis de equipos y mercado Under" />
        <button type="submit">Consultar Agente Deportivo</button>
      </form>

      <pre id="salida">Esperando consulta...</pre>

      <script>
        fetch('/api/images')
          .then(r => r.json())
          .then(data => {
            const g = document.getElementById('galeria');
            (data.images || []).forEach(img => {
              const el = document.createElement('img');
              el.src = img.url;
              el.alt = img.name;
              g.appendChild(el);
            });
          });

        document.getElementById('formPronostico').addEventListener('submit', async (e) => {
          e.preventDefault();
          const salida = document.getElementById('salida');
          salida.textContent = 'Analizando...';
          const partido = document.getElementById('partido').value;
          const mercado = document.getElementById('mercado').value;

          const res = await fetch('/api/pronostico', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ partido, mercado })
          });
          const data = await res.json();
          salida.textContent = data.ok ? data.respuesta : ('Error: ' + data.error);
        });
      </script>
    </body>
    </html>
  `);
});

app.listen(PORT, () => {
  console.log(`Servidor del agente deportivo corriendo en puerto ${PORT}`);
});
