const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. MIDDLEWARES GLOBALES (Indispensables para que la APK conecte sin bloqueos)
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 2. ARCHIVOS ESTÁTICOS DE LA INTERFAZ WEB
app.use(express.static(path.join(__dirname, 'public')));

// 3. FUNCIÓN CENTRAL DE ANÁLISIS DE PRONÓSTICOS
async function generarPronostico(deporte, mercado) {
  const apiKey = process.env.OPENAI_API_KEY || process.env.GROQ_API_KEY || process.env.GEMINI_API_KEY;
  
  if (!apiKey) {
    throw new Error('Falta configurar la API_KEY en las variables de entorno de Render.');
  }

  // Configuración por defecto para OpenAI (si usas Groq, cambia la URL a https://api.groq.com/openai/v1/chat/completions)
  const apiUrl = process.env.API_URL || 'https://api.openai.com/v1/chat/completions';
  const model = process.env.AI_MODEL || 'gpt-4o-mini';

  const promptSistema = `Eres un analista estadístico deportivo profesional de élite. 
Analiza datos históricos, estado de forma, bajas y tendencias actuales para entregar exactamente 3 jugadas de alto valor para hoy.
Responde ÚNICAMENTE en formato JSON válido con esta estructura exacta, sin texto adicional ni bloques markdown:
{
  "ok": true,
  "deporte": "${deporte}",
  "mercado": "${mercado}",
  "jugadas": [
    {
      "evento": "Equipo A vs Equipo B",
      "seleccion": "Pronóstico exacto",
      "cuota_estimada": "1.85",
      "analisis": "Explicación estadística breve y contundente"
    }
  ]
}`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: model,
      messages: [
        { role: 'system', content: promptSistema },
        { role: 'user', content: `Dame las 3 mejores jugadas del día para el deporte: ${deporte}, enfocado en el mercado: ${mercado}.` }
      ],
      temperature: 0.3
    })
  });

  if (!response.ok) {
    const errorTexto = await response.text();
    throw new Error(`Error del proveedor de IA (${response.status}): ${errorTexto}`);
  }

  const data = await response.json();
  const contenido = data.choices[0].message.content.trim();
  
  // Limpiar posibles etiquetas ```json si el modelo las incluye
  const jsonLimpio = contenido.replace(/^```json\s*/i, '').replace(/```\s*$/i, '');
  return JSON.parse(jsonLimpio);
}

// 4. RUTAS DE LA API (Cubrimos las variantes más comunes para evitar error 404/HTML)
const manejarPeticionPronostico = async (req, res) => {
  try {
    const deporte = req.body.deporte || req.query.deporte || 'Fútbol';
    const mercado = req.body.mercado || req.query.mercado || 'Ganador / Goles';

    console.log(`[CONSULTA] Deporte: ${deporte} | Mercado: ${mercado}`);
    const resultado = await generarPronostico(deporte, mercado);

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('[ERROR API]:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Error procesando el pronóstico en el servidor'
    });
  }
};

// Soportar POST y GET en las rutas posibles del frontend
app.post('/api/pronostico', manejarPeticionPronostico);
app.get('/api/pronostico', manejarPeticionPronostico);
app.post('/pronostico', manejarPeticionPronostico);
app.post('/consultar', manejarPeticionPronostico);

// 5. RUTA DE VERIFICACIÓN DE SALUD (Para probar rápido desde el navegador)
app.get('/api/health', (req, res) => {
  res.status(200).json({ ok: true, estado: 'Servidor activo y respondiendo JSON' });
});

// 6. BLINDAJE ANTI-HTML PARA RUTAS DE API INEXISTENTES
app.use('/api/*', (req, res) => {
  res.status(404).json({
    ok: false,
    error: `La ruta ${req.originalUrl} no existe en la API.`
  });
});

// 7. COMODÍN FINAL (Sirve la interfaz web solo para rutas que NO son de la API)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 8. INICIO DEL SERVIDOR
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en el puerto ${PORT}`);
});

