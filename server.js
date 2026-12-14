const express = require('express');
const app = express();
app.use(express.json());

// Llave de Groq configurada en las variables de entorno de Render
const GROQ_API_KEY = process.env.GROQ_API_KEY;

// Modelos activos en Groq (principal rápido + respaldo)
const MODELOS_GROQ = [
  'llama-3.1-8b-instant',
  'llama3-8b-8192',
  'mixtral-8x7b-32768'
];

// 1. Buscador web gratuito en DuckDuckGo sin dependencias externas
async function buscarEnDuckDuckGo(consulta) {
  try {
    const query = encodeURIComponent(`${consulta} estadisticas ultimos partidos lesionados bajas hoy`);
    const url = `https://html.duckduckgo.com/html/?q=${query}`;

    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8'
      }
    });

    const html = await response.text();
    const bloques = html.split('class="result__body"').slice(1, 7);

    if (bloques.length === 0) {
      return 'No se encontraron titulares recientes en la web para esta consulta.';
    }

    const resultados = bloques.map((bloque, index) => {
      const tituloMatch = bloque.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
      const snippetMatch = bloque.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);

      const titulo = tituloMatch ? tituloMatch[1].replace(/<[^>]+>/g, '').trim() : 'Sin título';
      const descripcion = snippetMatch ? snippetMatch[1].replace(/<[^>]+>/g, '').trim() : '';

      return `[Fuente ${index + 1}] ${titulo}: ${descripcion}`;
    });

    return resultados.join('\n');
  } catch (error) {
    console.error('Error en DuckDuckGo:', error.message);
    return 'No se pudo conectar con la búsqueda web en este momento.';
  }
}

// 2. Motor de análisis deportivo en Groq con respaldo de modelos
async function analizarConGroq(mensajeUsuario, datosWeb) {
  const horaColombia = new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' });

  const promptSistema = `Eres un analista deportivo profesional especializado exclusivamente en mercados de EQUIPOS (nunca jugadores individuales): Under de goles/puntos, tiros de esquina, tarjetas y hándicaps protegidos.
Hora actual en Colombia: ${horaColombia}.

REGLAS OBLIGATORIAS:
1. Usa los DATOS WEB EN VIVO adjuntos como fuente principal. Si falta información crítica de hoy (bajas de última hora, quintetos o alineaciones), dilo claramente sin inventar datos.
2. Evalúa en cada partido: racha de los últimos 10 juegos, fatiga/viajes, lesionados, ritmo ofensivo/defensivo y desglose por tiempos/cuartos/periodos.
3. Califica cada selección de 1% a 99%:
   - 70% a 99%: Selección fuerte / Top Pick.
   - Menos de 70%: Prioriza líneas de Under conservadoras o descarta.
4. Si el usuario envía varios partidos o pide cartelera, entrega un TOP 3 DE JUGADAS DEL DÍA ordenadas por probabilidad.
5. Formato de respuesta directo, sin relleno, en español:
   - Partido y Hora Colombia
   - Probabilidad (%) y Mercado recomendado (ej. Under 2.5 goles, Under 218.5 puntos, Hándicap +1.5)
   - Lectura clave (3 puntos concretos de por qué sale)`;

  let ultimoError = 'No se pudo obtener respuesta de Groq.';

  for (const modelo of MODELOS_GROQ) {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: modelo,
        temperature: 0.2,
        messages: [
          { role: 'system', content: promptSistema },
          {
            role: 'user',
            content: `CONSULTA / PARTIDOS:\n${mensajeUsuario}\n\nDATOS ENCONTRADOS EN DUCKDUCKGO:\n${datosWeb}`
          }
        ]
      })
    });

    const data = await response.json();

    if (response.ok && data.choices?.[0]?.message?.content) {
      return data.choices[0].message.content;
    }

    ultimoError = data.error?.message || `Fallo con modelo ${modelo}`;
    console.warn(`Modelo ${modelo} falló: ${ultimoError}`);
  }

  throw new Error(ultimoError);
}

// Ruta principal de verificación
app.get('/', (req, res) => {
  res.send('Servidor Deportivo Activo: DuckDuckGo + Groq Llama 3.1 8B');
});

// Controlador unificado para AutoResponder, POST y pruebas rápidas por navegador
const manejarConsulta = async (req, res) => {
  try {
    const mensaje = req.body?.query?.message || req.body?.message || req.body?.text || req.query?.q;

    if (!mensaje) {
      return res.status(400).json({ error: 'Envía el partido o consulta en el mensaje.' });
    }

    const datosWeb = await buscarEnDuckDuckGo(mensaje);
    const analisis = await analizarConGroq(mensaje, datosWeb);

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
  console.log(`Bot deportivo escuchando en puerto ${PORT}`);
});
