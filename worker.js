const LEAGUES = [
  ['Premier League', 'ENG_1_premier-league', 39],
  ['La Liga', 'ESP_1_la-liga', 140],
  ['Serie A', 'ITA_1_serie-a', 135],
  ['Bundesliga', 'GER_1_bundesliga', 78],
  ['Ligue 1', 'FRA_1_ligue-1', 61],
  ['Eredivisie', 'NED_1_eredivisie', 88],
  ['Primeira Liga', 'POR_1_primeira-liga', 94],
  ['Champions League', 'UEFA_1_champions-league', 2],
  ['Brasileirao', 'BRA_1_serie-a', 71],
  ['MLS', 'USA_1_mls', 253],
  ['Argentina', 'ARG_1_primera-division', 128]
];

const BASE = 'https://raw.githubusercontent.com/oladeeayo/open-matchday/master/data/';
const API_BASE = 'https://v3.football.api-sports.io/';
const REPORT_MAX_AGE_MS = 30 * 60 * 1000;
const EMPTY_CACHE_MAX_AGE_MS = 10 * 60 * 1000;

function parseCSV(s) {
  let a = [], r = [], v = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (q && s[i + 1] === '"') { v += '"'; i++; } else q = !q;
    } else if (c === ',' && !q) { r.push(v); v = ''; }
    else if ((c === '\n' || c === '\r') && !q) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      r.push(v); if (r.some(x => x !== '')) a.push(r);
      r = []; v = '';
    } else v += c;
  }
  r.push(v); if (r.some(x => x !== '')) a.push(r);
  const h = a.shift() || [];
  return a.map(x => Object.fromEntries(h.map((k, i) => [k, x[i] ?? ''])));
}

async function csv(folder, type) {
  const response = await fetch(`${BASE}${folder}/${type}_2627.csv`);
  if (!response.ok) throw new Error(`CSV no disponible: ${folder}/${type}`);
  return parseCSV(await response.text());
}

const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const fact = n => { let x = 1; for (let i = 2; i <= n; i++) x *= i; return x; };
const pois = (k, l) => Math.exp(-l) * Math.pow(l, k) / fact(k);

function normalizeTeamName(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\s+/g, ' ');
}

function predict(home, away, results) {
  const homeKey = normalizeTeamName(home);
  const awayKey = normalizeTeamName(away);
  const valid = x => x.ft_home !== '' && x.ft_away !== '' &&
    Number.isFinite(Number(x.ft_home)) && Number.isFinite(Number(x.ft_away));

  // Comparación normalizada para evitar diferencias de tildes, mayúsculas
  // y espacios entre API-SPORTS y los archivos históricos.
  const homeMatches = results.filter(x =>
    normalizeTeamName(x.home) === homeKey && valid(x));
  const awayMatches = results.filter(x =>
    normalizeTeamName(x.away) === awayKey && valid(x));

  // Orden cronológico antes de tomar los últimos partidos disponibles.
  const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));
  const h = homeMatches.sort(byDate).slice(-8);
  const a = awayMatches.sort(byDate).slice(-8);

  // No generar probabilidades con una muestra insuficiente.
  if (h.length < 4 || a.length < 4) return null;

  const lh = Math.max(0.25, Math.min(3.5,
    (avg(h.map(x => Number(x.ft_home))) +
     avg(a.map(x => Number(x.ft_home)))) / 2));
  const la = Math.max(0.25, Math.min(3.5,
    (avg(a.map(x => Number(x.ft_away))) +
     avg(h.map(x => Number(x.ft_away)))) / 2));

  let under = 0;
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      if (i + j <= 2) under += pois(i, lh) * pois(j, la);
    }
  }

  return {
    over25: Math.round((1 - under) * 100),
    lambdaHome: +lh.toFixed(2),
    lambdaAway: +la.toFixed(2),
    samplesHome: h.length,
    samplesAway: a.length,
    model: 'Poisson',
    note: 'Estimación estadística; no garantiza el resultado.'
  };
}

const pyDay = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

const getLastDay = day => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
};

function localDate(isoDate) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(isoDate));
  const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function ensureTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS predictions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, match_key TEXT NOT NULL UNIQUE,
    day TEXT NOT NULL, league TEXT NOT NULL, match_date TEXT NOT NULL,
    home TEXT NOT NULL, away TEXT NOT NULL, over25 INTEGER NOT NULL,
    fair_odds TEXT, category TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
    goals_home INTEGER, goals_away INTEGER, created_at TEXT NOT NULL, settled_at TEXT
  )`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_predictions_status ON predictions(status)`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_predictions_category ON predictions(category)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS combinations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, legs TEXT NOT NULL,
    combined_probability REAL NOT NULL, fair_odds REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, settled_at TEXT
  )`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_combinations_status ON combinations(status)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS reports (
    day TEXT PRIMARY KEY, body TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL,
    message TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS api_fixtures_cache (
    day TEXT PRIMARY KEY, body TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
}

async function apiFixtures(env, day) {
  if (!env.API_SPORTS_KEY) return {
    ok: false, error: 'Falta configurar API_SPORTS_KEY', fixtures: []
  };

  const cached = await env.DB.prepare(`
    SELECT body, created_at FROM api_fixtures_cache WHERE day = ?
  `).bind(day).first();

  if (cached) {
    try {
      const saved = JSON.parse(cached.body);
      const age = Date.now() - Date.parse(cached.created_at);
      if (Array.isArray(saved) && (saved.length > 0 ||
          (Number.isFinite(age) && age < EMPTY_CACHE_MAX_AGE_MS))) {
        return { ok: true, cached: true, fixtures: saved };
      }
    } catch { /* caché inválida: consultar nuevamente */ }
  }

  try {
    const url = new URL(`${API_BASE}fixtures`);
    url.searchParams.set('date', day);
    url.searchParams.set('timezone', 'America/Asuncion');
    const response = await fetch(url.toString(), {
      headers: { 'x-apisports-key': env.API_SPORTS_KEY }
    });
    const data = await response.json();

    if (!response.ok || (data.errors && Object.keys(data.errors).length))
      return { ok: false, error: data.errors || `HTTP ${response.status}`, fixtures: [] };
    if (!Array.isArray(data.response))
      return { ok: false, error: 'Respuesta inesperada de API-SPORTS', fixtures: [] };

    const leagueMap = new Map(LEAGUES.map(([name, folder, id]) => [Number(id), name]));
    const fixtures = data.response
      .filter(item => leagueMap.has(Number(item.league?.id)))
      .map(item => {
        const kickoff = item.fixture?.date || '';
        return {
          league: leagueMap.get(Number(item.league.id)),
          date: kickoff ? localDate(kickoff) : day,
          time: kickoff,
          home: item.teams?.home?.name || '',
          away: item.teams?.away?.name || '',
          fixtureId: item.fixture?.id || null,
          status: item.fixture?.status?.short || '',
          ft_home: item.goals?.home ?? '',
          ft_away: item.goals?.away ?? '',
          source: 'API-SPORTS'
        };
      })
      .filter(x => x.home && x.away && x.date === day && ['NS', 'TBD'].includes(x.status))
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));

    await env.DB.prepare(`
      INSERT OR REPLACE INTO api_fixtures_cache (day, body, created_at)
      VALUES (?, ?, ?)
    `).bind(day, JSON.stringify(fixtures), new Date().toISOString()).run();
    return { ok: true, cached: false, fixtures };
  } catch (error) {
    console.log('Error API-SPORTS:', String(error));
    return { ok: false, error: 'No se pudo consultar API-SPORTS', fixtures: [] };
  }
}

function matchKey(league, date, home, away) {
  return `${league}|${date}|${home}|${away}`;
}

async function savePrediction(env, p, day) {
  const category = Number(p.over25) >= 70 ? 'conservadora' : 'mayor_riesgo';
  await env.DB.prepare(`
    INSERT OR IGNORE INTO predictions
    (match_key,day,league,match_date,home,away,over25,fair_odds,category,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pending',?)
  `).bind(matchKey(p.league, p.date, p.home, p.away), day, p.league,
    p.date, p.home, p.away, p.over25, p.fairOdds, category,
    new Date().toISOString()).run();
}

async function settlePredictions(env, league, results) {
  const pending = await env.DB.prepare(`
    SELECT id,match_date,home,away FROM predictions
    WHERE league = ? AND status = 'pending'
  `).bind(league).all();
  for (const p of pending.results || []) {
    const result = results.find(x => x.date === p.match_date &&
      x.home === p.home && x.away === p.away &&
      x.ft_home !== '' && x.ft_away !== '' &&
      Number.isFinite(Number(x.ft_home)) && Number.isFinite(Number(x.ft_away)));
    if (!result) continue;
    const gh = Number(result.ft_home), ga = Number(result.ft_away);
    await env.DB.prepare(`
      UPDATE predictions SET status = ?, goals_home = ?, goals_away = ?, settled_at = ?
      WHERE id = ? AND status = 'pending'
    `).bind(gh + ga >= 3 ? 'acertado' : 'fallado', gh, ga,
      new Date().toISOString(), p.id).run();
  }
}

async function settleCombinations(env, league, results) {
  const pending = await env.DB.prepare(`SELECT id, legs FROM combinations WHERE status = 'pending'`).all();
  for (const combination of pending.results || []) {
    let legs;
    try { legs = JSON.parse(combination.legs); } catch { continue; }
    let changed = false;
    for (const leg of legs) {
      if (leg.league !== league || leg.status !== 'pending') continue;
      const result = results.find(x => x.date === leg.date && x.home === leg.home &&
        x.away === leg.away && x.ft_home !== '' && x.ft_away !== '' &&
        Number.isFinite(Number(x.ft_home)) && Number.isFinite(Number(x.ft_away)));
      if (!result) continue;
      const gh = Number(result.ft_home), ga = Number(result.ft_away);
      leg.goalsHome = gh; leg.goalsAway = ga;
      leg.status = gh + ga >= 3 ? 'acertado' : 'fallado';
      changed = true;
    }
    if (!changed) continue;
    const failed = legs.some(x => x.status === 'fallado');
    const allSettled = legs.every(x => ['acertado', 'fallado'].includes(x.status));
    const status = failed ? 'fallado' : allSettled ? 'acertado' : 'pending';
    await env.DB.prepare(`
      UPDATE combinations SET legs = ?, status = ?,
      settled_at = CASE WHEN ? != 'pending' THEN ? ELSE NULL END WHERE id = ?
    `).bind(JSON.stringify(legs), status, status, new Date().toISOString(), combination.id).run();
  }
}

async function createCombination(env, body) {
  if (!Array.isArray(body.legs) || body.legs.length < 1 || body.legs.length > 10)
    throw new Error('La combinación debe tener entre 1 y 10 partidos.');
  const legs = body.legs.map(raw => {
    const league = String(raw.league || '').trim();
    const date = String(raw.date || '').trim();
    const home = String(raw.home || '').trim();
    const away = String(raw.away || '').trim();
    const over25 = Number(raw.over25);
    if (!league || !date || !home || !away) throw new Error('Faltan datos de uno de los partidos.');
    if (!Number.isFinite(over25) || over25 < 1 || over25 > 100)
      throw new Error('La probabilidad de un partido no es válida.');
    return { league, date, home, away, over25, status: 'pending', goalsHome: null, goalsAway: null };
  });
  const unique = new Set(legs.map(p => matchKey(p.league, p.date, p.home, p.away)));
  if (unique.size !== legs.length) throw new Error('No se puede repetir un partido en la combinación.');
  const probability = legs.reduce((v, leg) => v * (leg.over25 / 100), 1);
  const fairOdds = 1 / probability;
  const createdAt = new Date().toISOString();
  const result = await env.DB.prepare(`
    INSERT INTO combinations (legs,combined_probability,fair_odds,status,created_at)
    VALUES (?,?,?,'pending',?)
  `).bind(JSON.stringify(legs), probability * 100, fairOdds, createdAt).run();
  return {
    id: result.meta.last_row_id, legs,
    combinedProbability: +(probability * 100).toFixed(2),
    fairOdds: +fairOdds.toFixed(2), status: 'pending', createdAt
  };
}

async function getCombinations(env) {
  const result = await env.DB.prepare(`
    SELECT id,legs,combined_probability,fair_odds,status,created_at,settled_at
    FROM combinations ORDER BY id DESC LIMIT 100
  `).all();
  return (result.results || []).map(row => ({ ...row, legs: JSON.parse(row.legs) }));
}

async function getPerformance(env) {
  const result = await env.DB.prepare(`
    SELECT category,status,COUNT(*) AS total FROM predictions GROUP BY category,status
  `).all();
  const stats = {
    conservadora: { acertados: 0, fallados: 0, pendientes: 0, porcentaje: null, evaluados: 0 },
    mayor_riesgo: { acertados: 0, fallados: 0, pendientes: 0, porcentaje: null, evaluados: 0 }
  };
  for (const row of result.results || []) {
    const s = stats[row.category];
    if (!s) continue;
    const estado = String(row.status).toLowerCase();
    if (['acertado', 'acertados', 'won'].includes(estado)) s.acertados += Number(row.total);
    else if (['fallado', 'fallados', 'lost'].includes(estado)) s.fallados += Number(row.total);
    else s.pendientes += Number(row.total);
  }
  for (const s of Object.values(stats)) {
    s.evaluados = s.acertados + s.fallados;
    s.porcentaje = s.evaluados ? Math.round(s.acertados / s.evaluados * 100) : null;
  }
  return stats;
}

async function getCombinationPerformance(env) {
  const result = await env.DB.prepare(`SELECT status, COUNT(*) AS total FROM combinations GROUP BY status`).all();
  const stats = { acertadas: 0, falladas: 0, pendientes: 0, evaluadas: 0, porcentaje: null, total: 0 };
  for (const row of result.results || []) {
    const total = Number(row.total); stats.total += total;
    if (row.status === 'acertado') stats.acertadas += total;
    else if (row.status === 'fallado') stats.falladas += total;
    else stats.pendientes += total;
  }
  stats.evaluadas = stats.acertadas + stats.falladas;
  stats.porcentaje = stats.evaluadas ? Math.round(stats.acertadas / stats.evaluadas * 100) : null;
  return stats;
}

async function build(env) {
  await ensureTables(env);
  const day = pyDay(), lastDay = getLastDay(day);
  const fixtures = [], picks = [];
  const api = await apiFixtures(env, day);
  let source = 'API-SPORTS';
  if (api.ok) fixtures.push(...api.fixtures);
  else {
    source = 'CSV de respaldo';
    console.log('API-SPORTS no disponible. Se usa CSV:', JSON.stringify(api.error));
  }

  for (const [league, folder] of LEAGUES) {
    try {
      const rs = await csv(folder, 'results');
      await settlePredictions(env, league, rs);
      await settleCombinations(env, league, rs);
      let leagueFixtures = [];
      if (api.ok) leagueFixtures = api.fixtures.filter(x => x.league === league);
      else {
        const fx = await csv(folder, 'fixtures');
        leagueFixtures = fx.filter(x => x.date >= day && x.date <= lastDay)
          .map(x => ({ league, ...x, source: 'CSV de respaldo' }));
      }
      for (const f of leagueFixtures) {
        const model = predict(f.home, f.away, rs);
        if (model && model.over25 >= 60) {
          const p = { league, ...f, ...model, fairOdds: (100 / model.over25).toFixed(2) };
          picks.push(p);
          await savePrediction(env, p, day);
        }
      }
    } catch (error) {
      console.log('Liga omitida:', folder, String(error));
    }
  }

  picks.sort((a, b) => b.over25 - a.over25);
  const report = {
    day,
    generatedAt: new Date().toISOString(),
    source,
    fixtures,
    picks: picks.slice(0, 5),
    diagnostics: {
      fixturesCount: fixtures.length,
      qualifiedPicks: picks.length,
      minimumProbability: 60,
      model: 'Poisson',
      explanation: picks.length
        ? 'Selecciones calculadas con al menos 4 resultados históricos por equipo.'
        : 'No se generaron selecciones: faltan muestras históricas suficientes o ningún partido alcanzó el 60%.'
    }
  };
  await env.DB.prepare(`
    INSERT OR REPLACE INTO reports(day,body,created_at) VALUES(?,?,?)
  `).bind(day, JSON.stringify(report), report.generatedAt).run();

  const message = picks.length
    ? `Oportunidades virtuales: ${picks.slice(0, 3).map(p =>
        `${p.home} vs ${p.away} (${p.over25}% Más de 2.5)`
      ).join('; ')}`
    : 'Hoy no hay recomendación que alcance el filtro del 60%.';
  // Mantener una sola alerta vigente por día: evita duplicados al refrescar el informe.
  await env.DB.prepare(`DELETE FROM alerts WHERE day = ?`).bind(day).run();
  await env.DB.prepare(`INSERT INTO alerts(day,message,created_at) VALUES(?,?,?)`)
    .bind(day, message, new Date().toISOString()).run();
  return report;
}

async function dashboardData(env, day) {
  const report = await env.DB.prepare(`SELECT body FROM reports WHERE day = ?`).bind(day).first();

  // Una alerta por día en el panel, incluso si existen duplicados históricos.
  const history = await env.DB.prepare(`
    SELECT a.day, a.message FROM alerts a
    WHERE a.id = (SELECT MAX(b.id) FROM alerts b WHERE b.day = a.day)
    ORDER BY a.day DESC LIMIT 7
  `).all();

  // Separar los partidos actuales y futuros de los resultados ya evaluados.
  const current = await env.DB.prepare(`
    SELECT league,match_date,home,away,over25,category,status,goals_home,goals_away
    FROM predictions WHERE match_date = ? AND status = 'pending'
    ORDER BY over25 DESC,id DESC LIMIT 50
  `).bind(day).all();
  const upcoming = await env.DB.prepare(`
    SELECT league,match_date,home,away,over25,category,status,goals_home,goals_away
    FROM predictions WHERE match_date > ? AND status = 'pending'
    ORDER BY match_date ASC,over25 DESC LIMIT 50
  `).bind(day).all();
  const settled = await env.DB.prepare(`
    SELECT league,match_date,home,away,over25,category,status,goals_home,goals_away
    FROM predictions WHERE status IN ('acertado','fallado')
    ORDER BY match_date DESC,id DESC LIMIT 50
  `).all();

  return {
    ...(report ? JSON.parse(report.body) : {
      day, fixtures: [], picks: [], generatedAt: null, source: null,
      diagnostics: { fixturesCount: 0, qualifiedPicks: 0, minimumProbability: 60, model: 'Poisson' }
    }),
    history: history.results || [],
    currentPredictions: current.results || [],
    upcomingPredictions: upcoming.results || [],
    performance: await getPerformance(env),
    predictionHistory: settled.results || [],
    combinationPerformance: await getCombinationPerformance(env),
    combinations: await getCombinations(env)
  };
}

async function sportsStatus(env) {
  if (!env.API_SPORTS_KEY)
    return Response.json({ ok: false, message: 'Falta configurar API_SPORTS_KEY' }, { status: 500 });
  try {
    const response = await fetch(`${API_BASE}status`, {
      headers: { 'x-apisports-key': env.API_SPORTS_KEY }
    });
    const data = await response.json();
    return Response.json({
      ok: response.ok, httpStatus: response.status,
      apiStatus: data.response?.account?.status ?? null,
      requests: data.response?.requests ?? null,
      errors: data.errors ?? null
    });
  } catch {
    return Response.json({ ok: false, message: 'No se pudo conectar con API-SPORTS' }, { status: 502 });
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === '/api/sports-status' && req.method === 'GET') return sportsStatus(env);
    if (u.pathname === '/api/health') return Response.json({ ok: true, app: 'GolStats PY' });
    if (u.pathname === '/api/config') return Response.json({ vapidPublicKey: '' });
    if (u.pathname === '/api/subscribe' && req.method === 'POST')
      return new Response('Las notificaciones push todavía no están habilitadas.', { status: 503 });

    if (u.pathname === '/api/today' && req.method === 'GET') {
      await ensureTables(env);
      const day = pyDay();
      const existing = await env.DB.prepare(`
        SELECT body, created_at FROM reports WHERE day = ?
      `).bind(day).first();
      let refresh = !existing;
      if (existing) {
        const generatedAt = Date.parse(existing.created_at);
        const age = Date.now() - generatedAt;
        if (!Number.isFinite(generatedAt) || age > REPORT_MAX_AGE_MS) refresh = true;
      }
      if (refresh) {
        try { await build(env); }
        catch (error) { console.log('Error al actualizar informe:', String(error)); }
      }
      return Response.json(await dashboardData(env, day));
    }

    if (u.pathname === '/api/performance' && req.method === 'GET') {
      await ensureTables(env);
      return Response.json({
        predictions: await getPerformance(env),
        combinations: await getCombinationPerformance(env)
      });
    }

    if (u.pathname === '/api/combinations') {
      await ensureTables(env);
      if (req.method === 'GET') return Response.json({
        combinations: await getCombinations(env),
        performance: await getCombinationPerformance(env)
      });
      if (req.method === 'POST') {
        try {
          const combination = await createCombination(env, await req.json());
          return Response.json({ ok: true, combination }, { status: 201 });
        } catch (error) {
          return Response.json({ ok: false, error: error.message || 'No se pudo guardar la combinación.' }, { status: 400 });
        }
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (u.pathname === '/api/run' && req.method === 'POST') {
      if (!env.ADMIN_TOKEN || req.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`)
        return new Response('Unauthorized', { status: 401 });
      try { return Response.json(await build(env)); }
      catch (error) {
        console.log('Error al generar informe:', String(error));
        return Response.json({ ok: false, error: 'No se pudo generar el informe.' }, { status: 500 });
      }
    }
    return env.ASSETS.fetch(req);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(build(env));
  }
};
