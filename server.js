const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// 1. MIDDLEWARES GLOBALES
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 2. ARCHIVOS ESTÁTICOS DE LA INTERFAZ WEB
app.use(express.static(path.join(__dirname, 'public')));

// 3. CACHÉ EN MEMORIA (30 MINUTOS)
const cache = new Map();

// CATÁLOGO COMPLETO DE LOS 32 DEPORTES
const LISTA_32_DEPORTES = [
  '1. Fútbol (ligas y copas mundiales)',
  '2. Baloncesto (NBA, Euroliga, FIBA)',
  '3. Tenis (ATP, WTA, Challenger, ITF)',
  '4. Béisbol (MLB, NPB, KBO, ligas invernales)',
  '5. Hockey sobre hielo (NHL, KHL, ligas europeas)',
  '6. Fútbol Americano (NFL, NCAA)',
  '7. Voleibol (ligas nacionales e internacionales)',
  '8. Rugby Union y Rugby League',
  '9. Balonmano (Handball)',
  '10. Tenis de Mesa (TT Cup, Setka Cup, Liga Pro)',
  '11. Bádminton',
  '12. Cricket',
  '13. Fútbol Sala (Futsal)',
  '14. Voleibol Playa',
  '15. Waterpolo',
  '16. Hockey sobre Césped',
  '17. Boxeo',
  '18. Artes Marciales Mixtas (MMA / UFC)',
  '19. Ciclismo (Ruta y Pista)',
  '20. Automovilismo (F1, NASCAR, IndyCar, Rally)',
  '21. Motociclismo (MotoGP, Superbike)',
  '22. Golf (PGA, LIV, European Tour)',
  '23. Snooker',
  '24. Dardos (PDC)',
  '25. eSports (League of Legends, CS2, Dota 2, Valorant)',
  '26. Fútbol Australiano (AFL)',
  '27. Floorball',
  '28. Bandy',
  '29. Lacrosse',
  '30. Squash',
  '31. Atletismo',
  '32. Natación'
];

// Obtiene todas las llaves configuradas en Render para rotar si una da 429
const getApiKeys = () => {
  const keys = [];
  if (process.env.GEMINI_API_KEY) keys.push(process.env.GEMINI_API_KEY.trim());
  if (process.env.GEMINI_API_KEY_2) keys.push(process.env.GEMINI_API_KEY_2.trim());
  if (process.env.GEMINI_API_KEY_3) keys.push(process.env.GEMINI_API_KEY_3.trim());
  return keys;
};

async function llamarGeminiConReintento(deporte, mercado, intentarConBusqueda = true) {
  const keys = getApiKeys();

  if (keys.length === 0) {
    throw new Error('No hay ninguna variable GEMINI_API_KEY configurada en Render.');
  }

  // Fecha y hora exacta en Colombia (UTC-5)
  const ahoraCol = new Date();
  const fechaHoy = ahoraCol.toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const horaActualCol = ahoraCol.toLocaleTimeString('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

  const esMultideporte = /multi|todos|32/i.test(deporte);
  const alcanceDeportivo = esMultideporte
    ? `MODO MULTIDEPORTES (32 DISCIPLINAS): Audita exhaustivamente toda la cartelera oficial de HOY en los 32 deportes listados abajo y selecciona únicamente las mejores oportunidades globales sin importar la disciplina:\n${LISTA_32_DEPORTES.join('\n')}`
    : `DEPORTE ESPECÍFICO: Audita exhaustivamente toda la cartelera oficial de HOY en ${deporte} (ligas principales, secundarias, copas locales y torneos internacionales activos).`;

  const esTodosLosMercados = /todo|todas|general|libre|mejor/i.test(mercado);
  const alcanceMercados = esTodosLosMercados
    ? `TODAS LAS CATEGORÍAS DE MERCADOS DE EQUIPO Y PARTIDO: Audita todas las líneas disponibles en casas de apuestas profesionales:
  1. Under del Partido (total combinado de goles, puntos, carreras, sets o juegos de ambos equipos).
  2. Under de Equipo (total de goles, puntos o carreras anotados por UN solo equipo específico).
  3. Hándicaps Protegidos (asiático o europeo de equipo/partido).
  4. Córners / Tiros de esquina (Under total partido o Under por equipo).
  5. Tarjetas / Amonestaciones (Under total partido o por equipo).
  6. Totales por Mitad / Periodo / Cuarto / Set (mercados de equipo o encuentro).`
    : `MERCADO PRIORITARIO: "${mercado}", evaluando tanto "Under del Partido" (total combinado) como "Under de Equipo" (anotación de un solo equipo) y sus líneas protegidas.`;

  const prompt = `Hoy es ${fechaHoy} y son las ${horaActualCol} (hora de Colombia, UTC-5).
Eres un analista estadístico deportivo cuantitativo de élite. Tómate el tiempo necesario para ejecutar una auditoría profunda, exhaustiva y sin afanes de toda la jornada.

1. BARRIDO CRONOLÓGICO PROFUNDO (00:00 A 23:59 HORA COLOMBIA):
${alcanceDeportivo}
- Escanea todos los bloques horarios de HOY (${fechaHoy}) desde las 00:00 hasta las 23:59 hora Colombia (madrugada, mañana, tarde y noche).

2. AUDITORÍA DE TODAS LAS CATEGORÍAS DE APUESTAS:
${alcanceMercados}
- REGLA DE EXCLUSIÓN: Analiza ÚNICAMENTE mercados de equipo o de partido completo. Está prohibido incluir apuestas individuales de jugadores (ni puntos, ni goles, ni rebotes de un jugador).

3. AUDITORÍA WEB OBLIGATORIA Y CERO INVENCIONES:
- Utiliza obligatoriamente la búsqueda en Google para verificar los partidos oficiales reales de HOY (${fechaHoy}), horarios exactos, bajas confirmadas, rotaciones, clima/superficie y rachas estadísticas reales.
- PROHIBICIÓN ABSOLUTA: No inventes partidos, equipos, ligas ni marcadores. Si hoy no existen suficientes eventos reales que superen el filtro del 80%-90%, devuelve únicamente los que sí pasen la auditoría o deja "jugadas" vacío explicando el motivo en "nota_auditoria".

4. FILTRO DE MÁXIMA ACERTABILIDAD (80% - 90%):
- Descarta cualquier partido parejo, volátil o con información incompleta.
- Selecciona ÚNICAMENTE las mejores joyas estadísticas del día (entre 3 y 5 jugadas élite máximo) cuya probabilidad matemática calculada esté entre el 80% y el 90%.
- Prioriza líneas protegidas y seguras (cuotas objetivo entre 1.40 y 1.85).

5. DELIMITACIÓN EXACTA EN CADA PRONÓSTICO:
- Especifica sin ambigüedad si la selección corresponde a "Under del Partido", "Under de Equipo", "Hándicap Protegido", "Córners" o "Tarjetas", indicando exactamente qué equipo o qué línea debe cumplirse.

6. FORMATO DE SALIDA (JSON PURO):
Responde ÚNICAMENTE con un objeto JSON válido, sin bloques de código markdown (\`\`\`), sin saludos ni texto adicional:
{
  "ok": true,
  "fecha": "${fechaHoy}",
  "hora_consulta_col": "${horaActualCol}",
  "modo": "${esMultideporte ? 'Multideportes (32 disciplinas)' : deporte}",
  "mercado_solicitado": "${mercado}",
  "nota_auditoria": "Resumen detallado del barrido realizado (00:00 a 23:59 COL), deportes y categorías revisadas",
  "jugadas": [
    {
      "deporte": "Nombre exacto del deporte",
      "evento": "Equipo Local vs Equipo Visitante (Liga/Torneo)",
      "horario_col": "HH:MM",
      "categoria_mercado": "Under del Partido | Under de Equipo | Hándicap Protegido | Córners | Tarjetas",
      "seleccion": "Pronóstico exacto y línea protegida",
      "cuota_estimada": "1.65",
      "probabilidad_estadistica": "87%",
      "analisis": "Justificación cuantitativa rigurosa con promedios reales, xG/Pace, defensa, bajas ofensivas y racha de últimos 5 juegos."
    }
  ]
}`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

  for (let i = 0; i < keys.length; i++) {
    const apiKey = keys[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json'
      }
    };

    if (intentarConBusqueda) {
      payload.tools = [{ google_search: {} }];
    }

    // Controlador de espera de hasta 2.5 minutos (150 segundos) para barrido profundo
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 150000);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (response.status === 429) {
        console.warn(`[QUOTA 429] Llave #${i + 1} agotada (búsqueda=${intentarConBusqueda}). Rotando...`);
        continue;
      }

      if (!response.ok) {
        const errorDetalle = await response.text();
        console.warn(`[ERROR HTTP ${response.status}] Llave #${i + 1}: ${errorDetalle}`);
        continue;
      }

      const data = await response.json();
      const textoRespuesta = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!textoRespuesta) {
        console.warn(`[VACÍO] Llave #${i + 1} sin respuesta.`);
        continue;
      }

      const jsonLimpio = textoRespuesta.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      return JSON.parse(jsonLimpio);
    } catch (error) {
      clearTimeout(timeoutId);
      console.warn(`[EXCEPCIÓN] Llave #${i + 1}: ${error.message}`);
    }
  }

  if (intentarConBusqueda) {
    console.warn('[RESPALDO ANTI-429] Reintentando sin herramienta google_search...');
    return llamarGeminiConReintento(deporte, mercado, false);
  }

  throw new Error('Todas las llaves de API superaron la cuota (429). Agrega una nueva llave en Render (GEMINI_API_KEY_2) o espera el reinicio.');
}

// 4. RUTAS DE LA API CON CACHÉ EN MEMORIA (30 MINUTOS)
const manejarPeticionPronostico = async (req, res) => {
  // Extiende el tiempo de respuesta de la petición HTTP a 3 minutos (180,000 ms)
  req.setTimeout(180000);
  res.setTimeout(180000);

  try {
    const deporte = req.body.deporte || req.query.deporte || 'Multideportes (32 deportes)';
    const mercado = req.body.mercado || req.query.mercado || 'Todas las categorías (Under Partido, Under Equipo, Hándicaps, Córners, Tarjetas)';
    const fechaClave = new Date().toLocaleDateString('es-CO', { timeZone: 'America/Bogota' });
    const cacheKey = `${fechaClave}_${deporte}_${mercado}`.toLowerCase();
    const ahora = Date.now();

    if (cache.has(cacheKey)) {
      const entradaCache = cache.get(cacheKey);
      if (ahora < entradaCache.expiresAt) {
        console.log(`[CACHÉ HIT] Sirviendo auditoría verificada: ${deporte} | ${mercado}`);
        return res.status(200).json(entradaCache.data);
      }
    }

    console.log(`[AUDITORÍA PROFUNDA INICIADA] Alcance: ${deporte} | Categorías: ${mercado}`);
    const resultado = await llamarGeminiConReintento(deporte, mercado, true);

    cache.set(cacheKey, {
      expiresAt: ahora + 30 * 60 * 1000,
      data: resultado
    });

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('[ERROR FINAL]:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Error al generar pronóstico'
    });
  }
};

app.post('/api/pronostico', manejarPeticionPronostico);
app.get('/api/pronostico', manejarPeticionPronostico);
app.post('/pronostico', manejarPeticionPronostico);
app.post('/consultar', manejarPeticionPronostico);

// 5. RUTA DE VERIFICACIÓN DE SALUD Y CATÁLOGO
app.get('/api/health', (req, res) => {
  res.status(200).json({
    ok: true,
    estado: 'Servidor cuantitativo Multideportes y Multicategoría activo (Timeout 180s)',
    modelo: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
    totalDeportes: LISTA_32_DEPORTES.length,
    totalLlaves: getApiKeys().length
  });
});

// 6. BLINDAJE ANTI-HTML PARA RUTAS API INEXISTENTES
app.use('/api/*', (req, res) => {
  res.status(404).json({
    ok: false,
    error: `La ruta ${req.originalUrl} no existe.`
  });
});

// 7. COMODÍN FINAL PARA LA INTERFAZ WEB
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 8. ARRANQUE DEL SERVIDOR CON TIMEOUT EXTENDIDO (3 MINUTOS)
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en puerto ${PORT} | 32 deportes + Multicategoría | Timeout: 180s`);
});

server.timeout = 180000;
server.keepAliveTimeout = 180000;
server.headersTimeout = 185000;
