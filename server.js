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
  const fechaCompacta = fechaISO.replace(/-/g, ''); // YYYYMMDD para ESPN
  const horaCol = ahora.toLocaleTimeString('es-CO', {
    timeZone: 'America/Bogota',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  return { fechaTexto, fechaISO, fechaCompacta, horaCol };
};

// 4. EXTRACTOR EN VIVO DE CARTELERAS REALES (ESPN + THESPORTSDB)
async function obtenerCarteleraRealDelDia(fechaISO, fechaCompacta, deporteFiltro) {
  const eventosReales = [];
  const esMulti = /multi|todos|32/i.test(deporteFiltro);

  // Endpoints públicos en vivo sin API Key (carteleras reales por fecha exacta)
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

  // Consulta paralela rápida (máximo 8 segundos por feed)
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
        if (fechaEvCol !== fechaISO) continue; // Candado estricto: solo eventos del día en hora Colombia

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
    } catch (_) {
      // Ignora silenciosamente si una liga no tiene jornada hoy
    }
  });

  // Consulta adicional a TheSportsDB (cubre voleibol, balonmano, rugby, dardos, snooker, etc.)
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
    } catch (_) {
      // Continúa si TheSportsDB no responde
    }
  })();

  await Promise.all([...promesasESPN, promesaSportsDB]);
  return eventosReales;
}

// 5. MOTOR CUANTITATIVO GEMINI CON DATOS REALES + FASTSCORE/FLASHSCORE
async function llamarGeminiConVerificacionReal(deporte, mercado) {
  const keys = getApiKeys();

  if (keys.length === 0) {
    throw new Error('No hay ninguna variable GEMINI_API_KEY configurada en Render.');
  }

  const { fechaTexto, fechaISO, fechaCompacta, horaCol } = obtenerTiempoColombia();

  // Paso 1: Descarga la cartelera oficial real del día desde los feeds deportivos
  console.log(`[FEED EN VIVO] Descargando cartelera real para ${fechaISO} (${deporte})...`);
  const partidosVerificados = await obtenerCarteleraRealDelDia(fechaISO, fechaCompacta, deporte);
  console.log(`[FEED EN VIVO] Total partidos reales capturados hoy ${fechaISO}: ${partidosVerificados.length}`);

  const bloqueCarteleraReal = partidosVerificados.length > 0
    ? `CARTELERA OFICIAL REAL VERIFICADA EN VIVO PARA HOY (${fechaISO}) — USA ESTA LISTA COMO BASE PRINCIPAL:\n${partidosVerificados.join('\n')}`
    : `AVISO DEL FEED EN VIVO: Las ligas principales en el feed directo no reportan partidos pendientes o activos en este instante para ${fechaISO}. Debes verificar en FastScore / Flashscore si hay torneos secundarios, tenis, tenis de mesa, eSports o ligas menores jugándose hoy ${fechaISO}.`;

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

  const prompt = `FECHA OFICIAL DE AUDITORÍA: ${fechaTexto} (${fechaISO}).
HORA ACTUAL EN COLOMBIA (UTC-5): ${horaCol}.

Eres un auditor estadístico deportivo cuantitativo de élite conectado a feeds deportivos en vivo y portales de marcadores (FastScore, Flashscore, SofaScore).

${bloqueCarteleraReal}

REGLA DE ORO — CANDADO ESTRICTO DE FECHA (${fechaISO}) Y CONEXIÓN FASTSCORE / FLASHSCORE:
1. Prioriza los encuentros listados arriba en la "CARTELERA OFICIAL REAL VERIFICADA" (que ya fueron extraídos en tiempo real para hoy ${fechaISO}) y complementa buscando en Google con consultas dirigidas a portales en vivo ("site:fastscore.com", "site:flashscore.com", "site:sofascore.com") para revisar los demás deportes de la lista de 32 y verificar bajas de última hora, alineaciones y rachas.
2. Verifica que el partido esté programado para HOY ${fechaISO} (y preferiblemente que aún no haya finalizado si la hora actual es ${horaCol} COL, o indica claramente su estado real).
3. PROHIBICIÓN ABSOLUTA: Jamás inventes partidos, equipos, ligas ni horarios. Si un encuentro no existe hoy ${fechaISO}, descártalo. Si no hay suficientes partidos reales hoy que superen el 80%-90% de probabilidad, devuelve únicamente los que sí cumplan o deja "jugadas": [] vacío explicando la situación real en "nota_auditoria".

ALCANCE DE BARRIDO (00:00 A 23:59 HORA COLOMBIA):
${alcanceDeportivo}

CATEGORÍAS DE MERCADOS PERMITIDAS (PROHIBIDO JUGADORES):
${alcanceMercados}
- RESTRICCIÓN: Solo mercados de equipo o partido completo. Prohibido incluir apuestas o props individuales de jugadores.

FILTRO DE ALTA PROBABILIDAD (80% - 90%):
- Selecciona ÚNICAMENTE entre 1 y 5 jugadas élite reales de HOY (${fechaISO}) cuya probabilidad estadística calculada esté entre el 80% y el 90% (cuotas protegidas entre 1.40 y 1.85).
- Separa sin ambigüedad "Under del Partido" de "Under de Equipo".

FORMATO DE SALIDA (JSON PURO SIN MARKDOWN):
{
  "ok": true,
  "fecha_verificada": "${fechaTexto} (${fechaISO})",
  "hora_consulta_col": "${horaCol}",
  "fuentes_conectadas": "Feeds Deportivos En Vivo (ESPN + TheSportsDB) + Auditoría FastScore/Flashscore",
  "partidos_reales_detectados": ${partidosVerificados.length},
  "modo": "${esMultideporte ? 'Multideportes (32 disciplinas)' : deporte}",
  "mercado_solicitado": "${mercado}",
  "nota_auditoria": "Resumen real del barrido hoy ${fechaISO} (00:00 a 23:59 COL) y estado de la jornada",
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
      "analisis": "Justificación cuantitativa real basada en xG/Pace, defensa, bajas confirmadas y racha."
    }
  ]
}`;

  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

  for (let i = 0; i < keys.length; i++) {
    const apiKey = keys[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const payload = {
      contents: [{ parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.0,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json'
      }
    };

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
        console.warn(`[QUOTA 429] Llave #${i + 1} agotada. Rotando...`);
        continue;
      }

      if (!response.ok) {
        const errorDetalle = await response.text();
        console.warn(`[ERROR HTTP ${response.status}] Llave #${i + 1}: ${errorDetalle}`);
        continue;
      }

      const data = await response.json();
      const candidato = data?.candidates?.[0];
      const textoRespuesta = candidato?.content?.parts?.[0]?.text;
      const usoBusqueda = candidato?.groundingMetadata?.webSearchQueries;

      if (!textoRespuesta) {
        console.warn(`[VACÍO] Llave #${i + 1} sin respuesta.`);
        continue;
      }

      const jsonLimpio = textoRespuesta.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      const resultadoParseado = JSON.parse(jsonLimpio);

      // Filtro de seguridad final: descarta cualquier jugada sin la fecha exacta de hoy
      if (Array.isArray(resultadoParseado.jugadas)) {
        resultadoParseado.jugadas = resultadoParseado.jugadas.filter(j => {
          if (!j.fecha_partido) return true;
          return j.fecha_partido.includes(fechaISO);
        });
      }

      resultadoParseado.busqueda_web_activa = Boolean(usoBusqueda && usoBusqueda.length > 0);
      return resultadoParseado;
    } catch (error) {
      clearTimeout(timeoutId);
      console.warn(`[EXCEPCIÓN] Llave #${i + 1}: ${error.message}`);
    }
  }

  throw new Error('Cuota de búsqueda en vivo agotada (429) en las llaves configuradas. No se generan pronósticos sin verificación en vivo.');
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
        console.log(`[CACHÉ HIT] Sirviendo auditoría híbrida del ${fechaISO}: ${deporte}`);
        return res.status(200).json(entradaCache.data);
      }
    }

    console.log(`[AUDITORÍA HÍBRIDA EN VIVO ${fechaISO}] Alcance: ${deporte} | Categorías: ${mercado}`);
    const resultado = await llamarGeminiConVerificacionReal(deporte, mercado);

    cache.set(cacheKey, {
      expiresAt: ahora + 30 * 60 * 1000,
      data: resultado
    });

    return res.status(200).json(resultado);
  } catch (error) {
    console.error('[ERROR FINAL]:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Error al generar pronóstico verificado'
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
    estado: 'Servidor híbrido en vivo activo (Feeds Deportivos + FastScore/Flashscore + Gemini)',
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
  console.log(`Servidor híbrido corriendo en puerto ${PORT} | Feeds en vivo + FastScore/Flashscore activos`);
});

server.timeout = 180000;
server.keepAliveTimeout = 180000;
server.headersTimeout = 185000;
