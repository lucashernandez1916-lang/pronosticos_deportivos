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

// Obtiene fecha y hora exacta en Colombia (America/Bogota)
const obtenerTiempoColombia = () => {
  const ahora = new Date();
  const fechaTexto = ahora.toLocaleDateString('es-CO', {
    timeZone: 'America/Bogota',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const fechaISO = ahora.toLocaleDateString('en-CA', {
    timeZone: 'America/Bogota'
  }); // YYYY-MM-DD
  const fechaCompacta = fechaISO.replace(/-/g, ''); // YYYYMMDD
  const horaCol = ahora.toLocaleTimeString('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  return { fechaTexto, fechaISO, fechaCompacta, horaCol };
};

// 4. EXTRACTOR EN VIVO DE CARTELERAS REALES (GRATUITO Y SIN CUOTA DE GEMINI)
async function obtenerCarteleraRealDelDia(fechaISO, fechaCompacta, deporteFiltro) {
  const eventosReales = [];
  const esMulti = /multi|todos|32/i.test(deporteFiltro);

  const fuentesESPN = [
    { nombre: 'Fútbol (Colombia Primera A)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/col.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Premier League)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (LaLiga España)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Serie A Italia)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/ita.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Bundesliga)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/ger.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Ligue 1)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/fra.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Champions League)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Copa Libertadores)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/conmebol.libertadores/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Liga MX)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/mex.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Fútbol (Liga Argentina)', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/arg.1/scoreboard?dates=${fechaCompacta}`, tag: 'fútbol' },
    { nombre: 'Baloncesto (NBA)', url: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${fechaCompacta}`, tag: 'baloncesto' },
    { nombre: 'Hockey (NHL)', url: `https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard?dates=${fechaCompacta}`, tag: 'hockey' },
    { nombre: 'Fútbol Americano (NFL)', url: `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=${fechaCompacta}`, tag: 'americano' },
    { nombre: 'Béisbol (MLB)', url: `https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard?dates=${fechaCompacta}`, tag: 'béisbol' },
    { nombre: 'Tenis (ATP)', url: `https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard?dates=${fechaCompacta}`, tag: 'tenis' },
    { nombre: 'Tenis (WTA)', url: `https://site.api.espn.com/apis/site/v2/sports/tennis/wta/scoreboard?dates=${fechaCompacta}`, tag: 'tenis' }
  ];

  const fuentesFiltradas = esMulti
    ? fuentesESPN
    : fuentesESPN.filter(f => deporteFiltro.toLowerCase().includes(f.tag));

  const promesasESPN = fuentesFiltradas.map(async (fuente) => {
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(fuente.url, { signal: controller.signal });
      clearTimeout(id);
      if (!resp.ok) return;

      const json = await resp.json();
      const events = json?.events || [];

      for (const ev of events) {
        const fechaEvento = ev.date ? new Date(ev.date) : null;
        if (!fechaEvento) continue;

        const fechaEvCol = fechaEvento.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
        if (fechaEvCol !== fechaISO) continue;

        const horaEvCol = fechaEvento.toLocaleTimeString('es-CO', {
          timeZone: 'America/Bogota',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        });
        const estado = ev?.status?.type?.description || 'Programado';
        const nombreEvento = ev.name || ev.shortName || 'Evento sin nombre';

        eventosReales.push(
          `[${fuente.nombre}] ${nombreEvento} | Fecha: ${fechaEvCol} | Hora COL: ${horaEvCol} | Estado: ${estado}`
        );
      }
    } catch (_) {}
  });

  const promesaSportsDB = (async () => {
    try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(`https://www.thesportsdb.com/api/v1/json/3/eventsday.php?d=${fechaISO}`, {
        signal: controller.signal
      });
      clearTimeout(id);
      if (!resp.ok) return;

      const json = await resp.json();
      const events = json?.events || [];
      for (const ev of events.slice(0, 60)) {
        const dep = ev.strSport || 'Deporte';
        if (!esMulti && !deporteFiltro.toLowerCase().includes(dep.toLowerCase())) continue;
        const liga = ev.strLeague || '';
        const hora = ev.strTime ? ev.strTime.slice(0, 5) : 'Por confirmar';
        const estado = ev.strStatus || 'Programado';
        eventosReales.push(
          `[${dep} - ${liga}] ${ev.strEvent} | Fecha: ${fechaISO} | Hora ref: ${hora} | Estado: ${estado}`
        );
      }
    } catch (_) {}
  })();

  await Promise.all([...promesasESPN, promesaSportsDB]);
  return eventosReales;
}

// 5. MOTOR GEMINI CON RESPALDO AUTOMÁTICO ANTI-429 SOBRE CARTELERA REAL
async function llamarGeminiConRespaldo(deporte, mercado, partidosVerificados = null, usarGoogleSearch = true) {
  const keys = getApiKeys();

  if (keys.length === 0) {
    throw new Error('No hay ninguna variable GEMINI_API_KEY configurada en Render.');
  }

  const { fechaTexto, fechaISO, fechaCompacta, horaCol } = obtenerTiempoColombia();

  // Descarga la cartelera real una sola vez antes de probar las llaves
  if (partidosVerificados === null) {
    console.log(`[FEED EN VIVO] Descargando cartelera real para ${fechaISO} (${deporte})...`);
    partidosVerificados = await obtenerCarteleraRealDelDia(fechaISO, fechaCompacta, deporte);
    console.log(`[FEED EN VIVO] Partidos reales capturados hoy ${fechaISO}: ${partidosVerificados.length}`);
  }

  const bloqueCarteleraReal = partidosVerificados.length > 0
    ? `CARTELERA OFICIAL REAL VERIFICADA PARA HOY (${fechaISO}) DESDE FEEDS EN VIVO — USA EXCLUSIVAMENTE ESTOS PARTIDOS COMO BASE:\n${partidosVerificados.join('\n')}`
    : `AVISO DEL FEED EN VIVO: No se detectaron partidos pendientes en los feeds directos para ${fechaISO} a esta hora (${horaCol} COL). Si no hay eventos verificables hoy, devuelve "jugadas": [] vacío sin inventar partidos.`;

  const esMultideporte = /multi|todos|32/i.test(deporte);
  const alcanceDeportivo = esMultideporte
    ? `MODO MULTIDEPORTES (32 DISCIPLINAS): Audita la cartelera oficial de HOY (${fechaTexto} / ${fechaISO}) en estas 32 disciplinas:\n${LISTA_32_DEPORTES.join('\n')}`
    : `DEPORTE ESPECÍFICO: Audita exclusivamente la cartelera oficial de HOY (${fechaTexto} / ${fechaISO}) en ${deporte}.`;

  const esTodosLosMercados = /todo|todas|general|libre|mejor/i.test(mercado);
  const alcanceMercados = esTodosLosMercados
    ? `TODAS LAS CATEGORÍAS DE MERCADOS DE EQUIPO Y PARTIDO:
  1. Under del Partido (total combinado de goles, puntos, carreras o sets de AMBOS equipos).
  2. Under de Equipo (total de goles, puntos o carreras anotados EXCLUSIVAMENTE por UN solo equipo).
  3. Hándicaps Protegidos (asiático o europeo de equipo/partido).
  4. Córners / Tiros de esquina (Under partido o Under equipo).
  5. Tarjetas / Amonestaciones (Under partido o Under equipo).
  6. Totales por Mitad / Periodo / Cuarto / Set.`
    : `MERCADO PRIORITARIO: "${mercado}", evaluando tanto "Under del Partido" (total combinado) como "Under de Equipo" (anotación de un solo equipo) y sus líneas protegidas.`;

  const instruccionFuente = usarGoogleSearch
    ? `Complementa la cartelera verificada consultando Google Search ("site:fastscore.com", "site:flashscore.com", "site:sofascore.com") para revisar bajas y estadísticas del día ${fechaISO}.`
    : `MODO ANÁLISIS DIRECTO (SIN CUOTA DE BÚSQUEDA WEB): Analiza estrictamente los partidos listados arriba en la CARTELERA OFICIAL REAL VERIFICADA usando tu base de conocimiento estadístico de promedios de goles/puntos, ritmo de juego y defensa. PROHIBIDO agregar partidos que no estén en esa lista real.`;

  const prompt = `FECHA OFICIAL DE AUDITORÍA: ${fechaTexto} (${fechaISO}).
HORA ACTUAL EN COLOMBIA (UTC-5): ${horaCol}.

Eres un analista estadístico deportivo cuantitativo de élite.

${bloqueCarteleraReal}

INSTRUCCIONES DE AUDITORÍA Y CANDADO DE FECHA (${fechaISO}):
1. ${instruccionFuente}
2. PROHIBICIÓN ABSOLUTA: Nunca inventes partidos, equipos ni horarios. Si no hay partidos reales disponibles hoy ${fechaISO} o ninguno cumple con el filtro del 80%-90%, devuelve "jugadas": [] vacío y explica claramente el estado de la jornada en "nota_auditoria".

ALCANCE DE BARRIDO (00:00 A 23:59 HORA COLOMBIA):
${alcanceDeportivo}

CATEGORÍAS DE MERCADOS PERMITIDAS (PROHIBIDO JUGADORES):
${alcanceMercados}
- RESTRICCIÓN: Solo mercados de equipo o partido completo. Prohibido incluir apuestas individuales de jugadores.

FILTRO DE ALTA PROBABILIDAD (80% - 90%):
- Selecciona ÚNICAMENTE entre 1 y 5 jugadas reales de HOY (${fechaISO}) cuya probabilidad estadística calculada esté entre el 80% y el 90% (cuotas protegidas entre 1.40 y 1.85).
- Separa sin ambigüedad "Under del Partido" de "Under de Equipo".

FORMATO DE SALIDA (JSON PURO SIN MARKDOWN):
{
  "ok": true,
  "fecha_verificada": "${fechaTexto} (${fechaISO})",
  "hora_consulta_col": "${horaCol}",
  "modo_motor": "${usarGoogleSearch ? 'Híbrido (Feeds En Vivo + Google Search FastScore)' : 'Respaldo Directo (Feeds En Vivo + Base Estadística)'}",
  "partidos_reales_detectados": ${partidosVerificados.length},
  "modo": "${esMultideporte ? 'Multideportes (32 disciplinas)' : deporte}",
  "mercado_solicitado": "${mercado}",
  "nota_auditoria": "Resumen real del barrido hoy ${fechaISO} (00:00 a 23:59 COL)",
  "jugadas": [
    {
      "deporte": "Nombre exacto del deporte",
      "evento": "Equipo Local vs Equipo Visitante (Liga/Torneo)",
      "fecha_partido": "${fechaISO}",
      "horario_col": "HH:MM",
      "categoria_mercado": "Under del Partido | Under de Equipo | Hándicap Protegido | Córners | Tarjetas",
      "seleccion": "Pronóstico exacto y línea protegida",
      "cuota_estimada": "1.65",
      "probabilidad_estadistica": "86%",
      "analisis": "Justificación cuantitativa real basada en promedios de anotación, ritmo, defensa y racha."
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
        temperature: 0.0,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json'
      }
    };

    if (usarGoogleSearch) {
      payload.tools = [{ google_search: {} }];
    }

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
        console.warn(`[QUOTA 429] Llave #${i + 1} agotada (search=${usarGoogleSearch}). Probando siguiente...`);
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
      const resultadoParseado = JSON.parse(jsonLimpio);

      if (Array.isArray(resultadoParseado.jugadas)) {
        resultadoParseado.jugadas = resultadoParseado.jugadas.filter(j => {
          if (!j.fecha_partido) return true;
          return j.fecha_partido.includes(fechaISO);
        });
      }

      return resultadoParseado;
    } catch (error) {
      clearTimeout(timeoutId);
      console.warn(`[EXCEPCIÓN] Llave #${i + 1}: ${error.message}`);
    }
  }

  // Si todas las llaves agotaron la cuota de Google Search (429), activa respaldo sin búsqueda sobre la cartelera real ya descargada
  if (usarGoogleSearch) {
    console.warn('[RESPALDO ANTI-429] Cuota de Google Search agotada. Analizando cartelera real en modo directo...');
    return llamarGeminiConRespaldo(deporte, mercado, partidosVerificados, false);
  }

  throw new Error('Todas las llaves de API superaron la cuota total (429) incluso sin búsqueda web. Espera el reinicio diario o agrega otra llave en Render.');
}

// 6. RUTAS DE LA API CON CACHÉ EN MEMORIA (30 MINUTOS)
const manejarPeticionPronostico = async (req, res) => {
  req.setTimeout(180000);
  res.setTimeout(180000);

  try {
    const deporte = req.body.deporte || req.query.deporte || 'Multideportes (32 deportes)';
    const mercado = req.body.mercado || req.query.mercado || 'Todas las categorías (Under Partido, Under Equipo, Hándicaps, Córners, Tarjetas)';
    const { fechaISO } = obtenerTiempoColombia();
    const cacheKey = `${fechaISO}_${deporte}_${mercado}`.toLowerCase();
    const ahora = Date.now();

    if (cache.has(cacheKey)) {
      const entradaCache = cache.get(cacheKey);
      if (ahora < entradaCache.expiresAt) {
        console.log(`[CACHÉ HIT] Sirviendo auditoría del ${fechaISO}: ${deporte}`);
        return res.status(200).json(entradaCache.data);
      }
    }

    console.log(`[AUDITORÍA INICIADA ${fechaISO}] Alcance: ${deporte} | Categorías: ${mercado}`);
    const resultado = await llamarGeminiConRespaldo(deporte, mercado, null, true);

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

// 7. RUTA DE VERIFICACIÓN DE SALUD
app.get('/api/health', (req, res) => {
  const { fechaTexto, fechaISO, horaCol } = obtenerTiempoColombia();
  res.status(200).json({
    ok: true,
    estado: 'Servidor activo con respaldo automático anti-429 sobre cartelera real',
    fechaColombia: `${fechaTexto} (${fechaISO})`,
    horaColombia: horaCol,
    modelo: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
    totalDeportes: LISTA_32_DEPORTES.length,
    totalLlaves: getApiKeys().length
  });
});

// 8. BLINDAJE ANTI-HTML PARA RUTAS API INEXISTENTES
app.use('/api/*', (req, res) => {
  res.status(404).json({
    ok: false,
    error: `La ruta ${req.originalUrl} no existe.`
  });
});

// 9. COMODÍN FINAL PARA LA INTERFAZ WEB
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 10. ARRANQUE DEL SERVIDOR CON TIMEOUT EXTENDIDO (3 MINUTOS)
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Servidor corriendo en puerto ${PORT} | Respaldo anti-429 + Feeds en vivo activos`);
});

server.timeout = 180000;
server.keepAliveTimeout = 180000;
server.headersTimeout = 185000;
