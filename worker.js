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
const EMPTY_CACHE_MAX_AGE_MS = 30 * 60 * 1000;
const FIXTURES_CACHE_MAX_AGE_MS = 30 * 60 * 1000;
const API_MIN_INTERVAL_MS = 10000; // separa solicitudes para reducir errores por límite de API
const MIN_PROBABILITY = 50;
const HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function parseCSV(s) {
  const rows = [];
  let row = [], value = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (quoted && s[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      row.push(value); value = '';
    } else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(value);
      if (row.some(x => x !== '')) rows.push(row);
      row = []; value = '';
    } else value += c;
  }
  row.push(value);
  if (row.some(x => x !== '')) rows.push(row);
  const headers = (rows.shift() || []).map(x => x.trim());
  return rows.map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] || '').trim()])));
}

async function csv(folder, type) {
  const response = await fetch(`${BASE}${folder}/${type}_2627.csv`);
  if (!response.ok) throw new Error(`CSV no disponible: ${folder}/${type}`);
  return parseCSV(await response.text());
}

const avg = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const factorial = n => { let v = 1; for (let i = 2; i <= n; i++) v *= i; return v; };
const poisson = (k, lambda) => Math.exp(-lambda) * Math.pow(lambda, k) / factorial(k);

function normalizeTeamName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

// Tolera diferencias habituales de escritura entre la app y API-SPORTS
// (FC, CF, AFC, SC, "The", puntuación y acentos), sin unir equipos ambiguos.
function comparableTeamName(value) {
  return normalizeTeamName(value).split(' ')
    .filter(part => !['fc', 'cf', 'afc', 'sc', 'club', 'the'].includes(part))
    .join(' ');
}
function sameTeamName(a, b) {
  const x = comparableTeamName(a), y = comparableTeamName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // Permite prefijos/sufijos de reserva solo cuando el nombre completo queda contenido.
  return x.length >= 6 && y.length >= 6 && (x.startsWith(y + ' ') || y.startsWith(x + ' '));
}

function validScore(x) {
  return x.ft_home !== '' && x.ft_away !== '' &&
    Number.isFinite(Number(x.ft_home)) && Number.isFinite(Number(x.ft_away));
}

function predict(home, away, results) {
  const hk = normalizeTeamName(home), ak = normalizeTeamName(away);
  const homeMatches = results.filter(x => normalizeTeamName(x.home) === hk && validScore(x));
  const awayMatches = results.filter(x => normalizeTeamName(x.away) === ak && validScore(x));
  const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));
  const h = [...homeMatches].sort(byDate).slice(-8);
  const a = [...awayMatches].sort(byDate).slice(-8);
  if (h.length < 4 || a.length < 4) return null;

  const lh = Math.max(0.25, Math.min(3.5,
    (avg(h.map(x => Number(x.ft_home))) + avg(a.map(x => Number(x.ft_home)))) / 2));
  const la = Math.max(0.25, Math.min(3.5,
    (avg(a.map(x => Number(x.ft_away))) + avg(h.map(x => Number(x.ft_away)))) / 2));

  let under = 0;
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++)
    if (i + j <= 2) under += poisson(i, lh) * poisson(j, la);

  return {
    over25: Math.round((1 - under) * 100),
    lambdaHome: +lh.toFixed(2), lambdaAway: +la.toFixed(2),
    samplesHome: h.length, samplesAway: a.length,
    model: 'Poisson',
    note: 'Estimación estadística basada en goles históricos; no garantiza resultados.'
  };
}

const pyDay = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

const addDays = (day, count) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
};

function localDate(isoDate) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date(isoDate));
  const v = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${v.year}-${v.month}-${v.day}`;
}

function key(league, date, home, away) {
  return [league, date, normalizeTeamName(home), normalizeTeamName(away)].join('|');
}

async function ensureTables(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL, created_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES app_users(id) ON DELETE CASCADE
  )`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry ON app_sessions(expires_at)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS app_invite_pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT, pin_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, consumed_at TEXT, consumed_by INTEGER
  )`).run();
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
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS api_catalog_cache (
    catalog TEXT PRIMARY KEY, body TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS api_results_cache (
    day TEXT PRIMARY KEY, body TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS api_request_gate (
    id INTEGER PRIMARY KEY CHECK(id=1), next_allowed_at INTEGER NOT NULL
  )`).run();
  await env.DB.prepare(`INSERT OR IGNORE INTO api_request_gate(id,next_allowed_at) VALUES(1,0)`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS api_status_cache (
    id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL, created_at TEXT NOT NULL
  )`).run();
}

// Reserva global y atómica: todas las rutas comparten el mismo intervalo.
async function acquireApiSlot(env) {
  const now = Date.now();
  const result = await env.DB.prepare(`UPDATE api_request_gate SET next_allowed_at=? WHERE id=1 AND next_allowed_at<=?`)
    .bind(now + API_MIN_INTERVAL_MS, now).run();
  return (result.meta?.changes || 0) > 0;
}

async function cachedJson(env, table, keyColumn, keyValue) {
  try {
    const row = await env.DB.prepare(`SELECT body,created_at FROM ${table} WHERE ${keyColumn}=?`).bind(keyValue).first();
    if (!row) return null;
    return { body: JSON.parse(row.body), createdAt: row.created_at };
  } catch { return null; }
}

// Catálogos oficiales: cada uno se consulta como máximo una vez al día.
async function apiCatalog(env, catalog) {
  if (!['bookmakers', 'bets'].includes(catalog))
    return { ok: false, error: 'Catálogo no válido', items: [] };
  if (!env.API_SPORTS_KEY)
    return { ok: false, error: 'Falta configurar API_SPORTS_KEY', items: [] };

  const cached = await env.DB.prepare(
    `SELECT body, created_at FROM api_catalog_cache WHERE catalog=?`
  ).bind(catalog).first();
  if (cached) {
    const age = Date.now() - Date.parse(cached.created_at);
    if (Number.isFinite(age) && age < 24 * 60 * 60 * 1000) {
      try { return { ok: true, cached: true, items: JSON.parse(cached.body), updatedAt: cached.created_at }; }
      catch { /* caché inválida: volver a consultar */ }
    }
  }

  if (!(await acquireApiSlot(env))) {
    const old = await cachedJson(env, 'api_catalog_cache', 'catalog', catalog);
    return old ? { ok: true, cached: true, items: old.body, updatedAt: old.createdAt } : { ok: false, waiting: true, error: 'API-SPORTS en pausa para respetar el límite de solicitudes', items: [] };
  }
  try {
    const response = await fetch(`${API_BASE}odds/${catalog}`, {
      headers: { 'x-apisports-key': env.API_SPORTS_KEY }
    });
    const data = await response.json();
    if (!response.ok || (data.errors && Object.keys(data.errors).length))
      return { ok: false, error: data.errors || `HTTP ${response.status}`, items: [] };
    if (!Array.isArray(data.response))
      return { ok: false, error: 'Respuesta inesperada de API-SPORTS', items: [] };
    const items = data.response.map(item => ({
      id: Number(item.id), name: String(item.name || item.label || '')
    })).filter(item => Number.isInteger(item.id) && item.name);
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT OR REPLACE INTO api_catalog_cache(catalog,body,created_at) VALUES(?,?,?)`)
      .bind(catalog, JSON.stringify(items), now).run();
    return { ok: true, cached: false, items, updatedAt: now };
  } catch (error) {
    console.log(`Error catálogo ${catalog}:`, String(error));
    return { ok: false, error: 'No se pudo consultar API-SPORTS', items: [] };
  }
}

async function apiCatalogs(env) {
  const [bookmakers, markets] = await Promise.all([
    apiCatalog(env, 'bookmakers'), apiCatalog(env, 'bets')
  ]);
  return { ok: bookmakers.ok && markets.ok, bookmakers, markets,
    note: 'Los identificadores se utilizan como filtros en /odds para consultar cuotas pre-partido.' };
}

async function apiFixtures(env, day, { force = false } = {}) {
  if (!env.API_SPORTS_KEY) return { ok: false, error: 'Falta configurar API_SPORTS_KEY', fixtures: [] };

  const cached = await env.DB.prepare(
    `SELECT body, created_at FROM api_fixtures_cache WHERE day = ?`
  ).bind(day).first();

  if (cached) {
    try {
      const saved = JSON.parse(cached.body);
      const age = Date.now() - Date.parse(cached.created_at);
      if (Array.isArray(saved) && !force && Number.isFinite(age) &&
          age < (saved.length > 0 ? FIXTURES_CACHE_MAX_AGE_MS : EMPTY_CACHE_MAX_AGE_MS))
        return { ok: true, cached: true, fixtures: saved };
    } catch { /* caché inválida: consultar API */ }
  }

  if (!(await acquireApiSlot(env))) {
    try { if (cached) return { ok: true, cached: true, fixtures: JSON.parse(cached.body) }; } catch {}
    return { ok: false, waiting: true, error: 'API-SPORTS en pausa; no se generarán predicciones nuevas', fixtures: [] };
  }
  try {
    const url = new URL(`${API_BASE}fixtures`);
    url.searchParams.set('date', day);
    url.searchParams.set('timezone', 'America/Asuncion');
    const response = await fetch(url, { headers: { 'x-apisports-key': env.API_SPORTS_KEY } });
    const data = await response.json();
    if (!response.ok || (data.errors && Object.keys(data.errors).length))
      return { ok: false, error: data.errors || `HTTP ${response.status}`, fixtures: [] };
    if (!Array.isArray(data.response))
      return { ok: false, error: 'Respuesta inesperada de API-SPORTS', fixtures: [] };

    const leagueMap = new Map(LEAGUES.map(([name, , id]) => [Number(id), name]));
    const fixtures = data.response
      .filter(x => leagueMap.has(Number(x.league?.id)))
      .map(x => {
        const kickoff = x.fixture?.date || '';
        return {
          league: leagueMap.get(Number(x.league.id)),
          date: kickoff ? localDate(kickoff) : day,
          time: kickoff,
          home: x.teams?.home?.name || '', away: x.teams?.away?.name || '',
          fixtureId: x.fixture?.id || null, status: x.fixture?.status?.short || '',
          ft_home: x.goals?.home ?? '', ft_away: x.goals?.away ?? '',
          source: 'API-SPORTS'
        };
      })
      .filter(x => x.home && x.away && x.date === day && ['NS', 'TBD'].includes(x.status))
      .sort((a, b) => String(a.time).localeCompare(String(b.time)));

    await env.DB.prepare(`INSERT OR REPLACE INTO api_fixtures_cache(day,body,created_at) VALUES(?,?,?)`)
      .bind(day, JSON.stringify(fixtures), new Date().toISOString()).run();
    return { ok: true, cached: false, fixtures };
  } catch (error) {
    console.log('Error API-SPORTS:', String(error));
    return { ok: false, error: 'No se pudo consultar API-SPORTS', fixtures: [] };
  }
}


// Resultados oficiales de API-SPORTS. Caché breve para evitar consumir cuota en cada visita.
const FINAL_STATUSES = new Set(['FT', 'AET', 'PEN']);
const VOID_STATUSES = new Set(['SUSP', 'CANC', 'ABD', 'AWD', 'WO']);
const RESULT_CACHE_MS = 5 * 60 * 1000;

async function apiFinalResults(env, day) {
  if (!env.API_SPORTS_KEY) return { ok: false, fixtures: [] };
  const cached = await env.DB.prepare(
    `SELECT body,created_at FROM api_results_cache WHERE day=?`
  ).bind(day).first();
  if (cached) {
    const age = Date.now() - Date.parse(cached.created_at);
    if (Number.isFinite(age) && age >= 0 && age < RESULT_CACHE_MS) {
      try { return { ok: true, cached: true, fixtures: JSON.parse(cached.body) }; }
      catch { /* caché dañada: consultar API */ }
    }
  }
  if (!(await acquireApiSlot(env))) { try { if (cached) return { ok: true, cached: true, fixtures: JSON.parse(cached.body) }; } catch {} return { ok: false, waiting: true, fixtures: [] }; }
  try {
    const url = new URL(`${API_BASE}fixtures`);
    url.searchParams.set('date', day);
    url.searchParams.set('timezone', 'America/Asuncion');
    const response = await fetch(url, { headers: { 'x-apisports-key': env.API_SPORTS_KEY } });
    const data = await response.json();
    if (!response.ok || (data.errors && Object.keys(data.errors).length)) {
      console.log('API-SPORTS resultados:', JSON.stringify(data.errors || response.status));
      return { ok: false, fixtures: [] };
    }
    const leagueMap = new Map(LEAGUES.map(([name, , id]) => [Number(id), name]));
    const fixtures = (Array.isArray(data.response) ? data.response : [])
      .filter(x => leagueMap.has(Number(x.league?.id)) && (FINAL_STATUSES.has(x.fixture?.status?.short) || VOID_STATUSES.has(x.fixture?.status?.short)))
      .filter(x => VOID_STATUSES.has(x.fixture?.status?.short) || (Number.isInteger(x.goals?.home) && Number.isInteger(x.goals?.away)))
      .map(x => ({
        league: leagueMap.get(Number(x.league.id)),
        date: x.fixture?.date ? localDate(x.fixture.date) : day,
        home: x.teams?.home?.name || '', away: x.teams?.away?.name || '',
        goalsHome: x.goals?.home ?? null, goalsAway: x.goals?.away ?? null,
        fixtureId: x.fixture?.id || null, status: x.fixture?.status?.short || ''
      })).filter(x => x.home && x.away && x.date === day);
    const now = new Date().toISOString();
    await env.DB.prepare(`INSERT OR REPLACE INTO api_results_cache(day,body,created_at) VALUES(?,?,?)`)
      .bind(day, JSON.stringify(fixtures), now).run();
    return { ok: true, cached: false, fixtures };
  } catch (error) {
    console.log('Error consultando resultados oficiales:', String(error));
    return { ok: false, fixtures: [] };
  }
}

async function settleAllPending(env) {
  await ensureTables(env);
  const predRows = await env.DB.prepare(`SELECT id,league,match_date,home,away FROM predictions WHERE status='pending'`).all();
  const comboRows = await env.DB.prepare(`SELECT id,legs FROM combinations WHERE status='pending'`).all();
  const pendingPredictions = predRows.results || [];
  const pendingCombinations = comboRows.results || [];
  const targets = new Map();
  const addTarget = (league, date, home, away) => {
    if (!league || !date || !home || !away) return;
    const k = `${league}|${date}`;
    if (!targets.has(k)) targets.set(k, { league, date });
  };
  for (const p of pendingPredictions) addTarget(p.league, p.match_date, p.home, p.away);
  const parsedCombinations = [];
  for (const row of pendingCombinations) {
    try {
      const legs = JSON.parse(row.legs).map(normalizeLeg);
      parsedCombinations.push({ row, legs });
      for (const leg of legs) if (leg.status === 'pending') addTarget(leg.league, leg.date, leg.home, leg.away);
    } catch (error) { console.log('Combinación inválida', row.id, String(error)); }
  }

  const today = pyDay();
  const dates = [...new Set([...targets.values()].map(x => x.date).filter(d => d <= today))].sort().reverse();
  const resultsByDay = new Map();
  // La fecha más reciente se prioriza para que el historial actual no quede bloqueado por fechas antiguas.
  // Las demás fechas se procesan en ejecuciones posteriores si el límite de API impide consultarlas.
  for (const date of dates) {
    const result = await apiFinalResults(env, date);
    if (result.ok) resultsByDay.set(date, result.fixtures);
    if (result.waiting) break;
    if (!result.cached) break; // una consulta nueva por ejecución respeta el intervalo de API-SPORTS
  }
  let predictionsSettled = 0, combinationsSettled = 0;
  const findResult = (league, date, home, away) => {
    const candidates = (resultsByDay.get(date) || []).filter(x => x.league === league);
    const exact = candidates.find(x => normalizeTeamName(x.home) === normalizeTeamName(home) &&
      normalizeTeamName(x.away) === normalizeTeamName(away));
    if (exact) return exact;
    const near = candidates.filter(x => sameTeamName(x.home, home) && sameTeamName(x.away, away));
    // Si hay más de una coincidencia posible, no liquida para evitar asignar otro partido.
    return near.length === 1 ? near[0] : null;
  };
  const resultStatus = r => VOID_STATUSES.has(r.status) ? 'anulado' :
    (FINAL_STATUSES.has(r.status) && Number.isInteger(r.goalsHome) && Number.isInteger(r.goalsAway)
      ? (r.goalsHome + r.goalsAway >= 3 ? 'acertado' : 'fallado') : null);

  for (const p of pendingPredictions) {
    const r = findResult(p.league, p.match_date, p.home, p.away);
    const status = r && resultStatus(r);
    if (!status) continue;
    const update = await env.DB.prepare(`UPDATE predictions SET status=?,goals_home=?,goals_away=?,settled_at=? WHERE id=? AND status='pending'`)
      .bind(status, r.goalsHome, r.goalsAway, new Date().toISOString(), p.id).run();
    predictionsSettled += update.meta?.changes || 0;
  }

  for (const item of parsedCombinations) {
    let changed = false;
    for (const leg of item.legs) {
      if (leg.status !== 'pending') continue;
      const r = findResult(leg.league, leg.date, leg.home, leg.away);
      const status = r && resultStatus(r);
      if (!status) continue;
      leg.status = status;
      leg.goalsHome = r.goalsHome;
      leg.goalsAway = r.goalsAway;
      changed = true;
    }
    const active = item.legs.filter(x => x.status !== 'anulado');
    const failed = active.some(x => x.status === 'fallado');
    const complete = active.length > 0 && active.every(x => x.status === 'acertado' || x.status === 'fallado');
    const allVoided = item.legs.length > 0 && active.length === 0;
    const status = failed ? 'fallado' : allVoided ? 'anulada' : complete ? 'acertado' : 'pending';
    if (!changed && status === 'pending') continue;
    const now = new Date().toISOString();
    const update = await env.DB.prepare(`UPDATE combinations SET legs=?,status=?,settled_at=CASE WHEN ?='pending' THEN NULL ELSE COALESCE(settled_at,?) END WHERE id=? AND status='pending'`)
      .bind(JSON.stringify(item.legs), status, status, now, item.row.id).run();
    combinationsSettled += update.meta?.changes || 0;
  }
  return { ok: true, predictionsSettled, combinationsSettled, datesChecked: resultsByDay.size, datesWaiting: Math.max(0, dates.length - resultsByDay.size) };
}

async function savePrediction(env, p, day) {
  const category = Number(p.over25) >= 70 ? 'conservadora' : 'mayor_riesgo';
  await env.DB.prepare(`INSERT OR IGNORE INTO predictions
    (match_key,day,league,match_date,home,away,over25,fair_odds,category,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pending',?)`)
    .bind(key(p.league, p.date, p.home, p.away), day, p.league, p.date, p.home, p.away,
      p.over25, p.fairOdds, category, new Date().toISOString()).run();
}

async function settlePredictions(env, league, results) {
  const pending = await env.DB.prepare(
    `SELECT id,match_date,home,away FROM predictions WHERE league=? AND status='pending'`
  ).bind(league).all();
  for (const p of pending.results || []) {
    const result = results.find(x => x.date === p.match_date &&
      normalizeTeamName(x.home) === normalizeTeamName(p.home) &&
      normalizeTeamName(x.away) === normalizeTeamName(p.away) && validScore(x));
    if (!result) continue;
    const gh = Number(result.ft_home), ga = Number(result.ft_away);
    await env.DB.prepare(`UPDATE predictions SET status=?,goals_home=?,goals_away=?,settled_at=?
      WHERE id=? AND status='pending'`)
      .bind(gh + ga >= 3 ? 'acertado' : 'fallado', gh, ga, new Date().toISOString(), p.id).run();
  }
}

function normalizeLeg(raw) {
  return {
    league: raw.league || raw.liga || '',
    date: raw.date || raw.fecha || raw.match_date || raw.fecha_partido || '',
    home: raw.home || raw.local || '',
    away: raw.away || raw.visitante || raw.visita || '',
    over25: Number(raw.over25 ?? raw['más_25'] ?? raw['más de 25'] ?? 0),
    status: raw.status || raw.estado || 'pending',
    goalsHome: raw.goalsHome ?? raw.goals_home ?? raw.goles_local ?? null,
    goalsAway: raw.goalsAway ?? raw.goals_away ?? raw.goles_visitante ?? null
  };
}

async function settleCombinations(env, league, results) {
  const pending = await env.DB.prepare(`SELECT id,legs FROM combinations WHERE status='pending'`).all();
  for (const item of pending.results || []) {
    let legs;
    try { legs = JSON.parse(item.legs).map(normalizeLeg); } catch { continue; }
    let changed = false;
    for (const leg of legs) {
      if (leg.league !== league || leg.status !== 'pending') continue;
      const r = results.find(x => x.date === leg.date &&
        normalizeTeamName(x.home) === normalizeTeamName(leg.home) &&
        normalizeTeamName(x.away) === normalizeTeamName(leg.away) && validScore(x));
      if (!r) continue;
      const gh = Number(r.ft_home), ga = Number(r.ft_away);
      leg.goalsHome = gh; leg.goalsAway = ga;
      leg.status = gh + ga >= 3 ? 'acertado' : 'fallado';
      changed = true;
    }
    if (!changed) continue;
    const failed = legs.some(x => x.status === 'fallado');
    const complete = legs.every(x => ['acertado', 'fallado'].includes(x.status));
    const status = failed ? 'fallado' : complete ? 'acertado' : 'pending';
    await env.DB.prepare(`UPDATE combinations SET legs=?,status=?,
      settled_at=CASE WHEN ?!='pending' THEN ? ELSE NULL END WHERE id=?`)
      .bind(JSON.stringify(legs), status, status, new Date().toISOString(), item.id).run();
  }
}

async function createCombination(env, body) {
  if (!Array.isArray(body.legs) || body.legs.length < 1 || body.legs.length > 10)
    throw new Error('La combinación debe tener entre 1 y 10 partidos.');
  const legs = body.legs.map(raw => {
    const leg = normalizeLeg(raw);
    if (!leg.league || !leg.date || !leg.home || !leg.away)
      throw new Error('Faltan datos de uno de los partidos.');
    if (!Number.isFinite(leg.over25) || leg.over25 < MIN_PROBABILITY || leg.over25 > 100)
      throw new Error('Solo se aceptan partidos con probabilidad mínima del 50%.');
    return { ...leg, status: 'pending', goalsHome: null, goalsAway: null };
  });
  if (new Set(legs.map(x => key(x.league, x.date, x.home, x.away))).size !== legs.length)
    throw new Error('No se puede repetir un partido en la combinación.');
  const probability = legs.reduce((v, x) => v * x.over25 / 100, 1);
  const fairOdds = 1 / probability;
  const createdAt = new Date().toISOString();
  const result = await env.DB.prepare(`INSERT INTO combinations
    (legs,combined_probability,fair_odds,status,created_at) VALUES(?,?,?,'pending',?)`)
    .bind(JSON.stringify(legs), probability * 100, fairOdds, createdAt).run();
  return { id: result.meta.last_row_id, legs, combinedProbability: +(probability * 100).toFixed(2),
    fairOdds: +fairOdds.toFixed(2), status: 'pending', createdAt };
}

async function getCombinations(env) {
  const result = await env.DB.prepare(`SELECT id,legs,combined_probability,fair_odds,status,created_at,settled_at
    FROM combinations ORDER BY id DESC LIMIT 200`).all();
  const seen = new Set(), output = [];
  for (const row of result.results || []) {
    let legs;
    try { legs = JSON.parse(row.legs).map(normalizeLeg); } catch { continue; }
    const signature = legs.map(x => key(x.league, x.date, x.home, x.away)).sort().join('||');
    const uniqueKey = `${signature}|${row.status}`;
    if (seen.has(uniqueKey)) continue;
    seen.add(uniqueKey);
    output.push({ ...row, legs });
  }
  return output.slice(0, 100);
}

async function getPerformance(env) {
  const result = await env.DB.prepare(`SELECT category,status,COUNT(*) total FROM predictions GROUP BY category,status`).all();
  const stats = {
    conservadora: { acertados: 0, fallados: 0, anulados: 0, pendientes: 0, porcentaje: null, evaluados: 0 },
    mayor_riesgo: { acertados: 0, fallados: 0, anulados: 0, pendientes: 0, porcentaje: null, evaluados: 0 }
  };
  for (const row of result.results || []) {
    const s = stats[row.category]; if (!s) continue;
    const status = String(row.status).toLowerCase(), n = Number(row.total);
    if (['acertado','acertados','won'].includes(status)) s.acertados += n;
    else if (['fallado','fallados','lost'].includes(status)) s.fallados += n;
    else if (status === 'anulado') s.anulados += n;
    else s.pendientes += n;
  }
  for (const s of Object.values(stats)) {
    s.evaluados = s.acertados + s.fallados;
    s.porcentaje = s.evaluados ? Math.round(s.acertados / s.evaluados * 100) : null;
  }
  return stats;
}

async function getCombinationPerformance(env) {
  const result = await env.DB.prepare(`SELECT status,COUNT(*) total FROM combinations GROUP BY status`).all();
  const s = { acertadas: 0, falladas: 0, anuladas: 0, pendientes: 0, evaluadas: 0, porcentaje: null, total: 0 };
  for (const row of result.results || []) {
    const n = Number(row.total); s.total += n;
    if (row.status === 'acertado') s.acertadas += n;
    else if (row.status === 'fallado') s.falladas += n;
    else if (row.status === 'anulada') s.anuladas += n;
    else s.pendientes += n;
  }
  s.evaluadas = s.acertadas + s.falladas;
  s.porcentaje = s.evaluadas ? Math.round(s.acertadas / s.evaluadas * 100) : null;
  return s;
}

async function getPeriodPerformance(env, days) {
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const [predRows, comboRows] = await Promise.all([
    env.DB.prepare(`SELECT status,COUNT(*) total FROM predictions WHERE settled_at>=? GROUP BY status`).bind(cutoff).all(),
    env.DB.prepare(`SELECT status,COUNT(*) total FROM combinations WHERE settled_at>=? GROUP BY status`).bind(cutoff).all()
  ]);
  const p = { acertados: 0, fallados: 0, anulados: 0, evaluados: 0, porcentaje: null };
  for (const r of predRows.results || []) {
    const status = String(r.status).toLowerCase(), n = Number(r.total);
    if (['acertado','acertados','won'].includes(status)) p.acertados += n;
    else if (['fallado','fallados','lost'].includes(status)) p.fallados += n;
    else if (status === 'anulado') p.anulados += n;
  }
  p.evaluados = p.acertados + p.fallados;
  p.porcentaje = p.evaluados ? Math.round(p.acertados / p.evaluados * 100) : null;
  const c = { ganadas: 0, perdidas: 0, anuladas: 0, evaluadas: 0, porcentaje: null };
  for (const r of comboRows.results || []) {
    if (r.status === 'acertado') c.ganadas += Number(r.total);
    if (r.status === 'fallado') c.perdidas += Number(r.total);
    if (r.status === 'anulada') c.anuladas += Number(r.total);
  }
  c.evaluadas = c.ganadas + c.perdidas;
  c.porcentaje = c.evaluadas ? Math.round(c.ganadas / c.evaluadas * 100) : null;
  return { days, predictions: p, combinations: c };
}

async function build(env, { force = false } = {}) {
  await ensureTables(env);
  const day = pyDay();

  // Primero consultar el calendario oficial. Nunca usar fixtures CSV para crear picks.
  const api = await apiFixtures(env, day, { force });
  if (!api.ok) {
    const old = await env.DB.prepare(`SELECT body,created_at FROM reports WHERE day=?`).bind(day).first();
    if (old) {
      try {
        const report = JSON.parse(old.body);
        return { ...report, stale: true, refreshError: api.error || 'API-SPORTS temporalmente no disponible', source: report.source || 'Último informe guardado' };
      } catch {}
    }
    const empty = { day, generatedAt: null, source: 'Sin datos oficiales', fixtures: [], picks: [],
      stale: false, refreshError: api.error || 'API-SPORTS no disponible',
      diagnostics: { fixturesCount: 0, qualifiedPicks: 0, minimumProbability: MIN_PROBABILITY, model: 'Poisson',
        explanation: 'No se generaron predicciones porque no se pudo verificar el calendario oficial.' } };
    return empty;
  }

  const fixtures = api.fixtures || [];
  const picks = [];
  for (const [league, folder] of LEAGUES) {
    if (league === 'Copa del Rey') continue; // no existe histórico independiente configurado
    const leagueFixtures = fixtures.filter(x => x.league === league);
    if (!leagueFixtures.length) continue;
    try {
      // El CSV se usa únicamente como histórico estadístico; nunca como calendario.
      const results = await csv(folder, 'results');
      for (const fixture of leagueFixtures) {
        const model = predict(fixture.home, fixture.away, results);
        if (model && model.over25 >= MIN_PROBABILITY) {
          const p = { league, ...fixture, ...model, fairOdds: (100 / model.over25).toFixed(2) };
          picks.push(p);
          await savePrediction(env, p, day);
        }
      }
    } catch (error) { console.log('Histórico omitido:', league, String(error)); }
  }

  picks.sort((a, b) => b.over25 - a.over25);
  const report = { day, generatedAt: new Date().toISOString(), source: api.cached ? 'API-SPORTS (caché)' : 'API-SPORTS',
    fixtures, picks: picks.slice(0, 5),
    diagnostics: { fixturesCount: fixtures.length, qualifiedPicks: picks.length, minimumProbability: MIN_PROBABILITY, model: 'Poisson',
      historicalSource: 'CSV de resultados; calendario verificado por API-SPORTS',
      explanation: picks.length ? 'Estimaciones Poisson con al menos 4 partidos históricos por equipo y calendario oficial.' :
        'No hay selecciones que superen el filtro o faltan muestras históricas suficientes.' } };
  await env.DB.prepare(`INSERT OR REPLACE INTO reports(day,body,created_at) VALUES(?,?,?)`)
    .bind(day, JSON.stringify(report), report.generatedAt).run();
  const message = picks.length ? `Oportunidades virtuales: ${picks.slice(0, 3).map(p => `${p.home} vs ${p.away} (${p.over25}% Más de 2.5)`).join('; ')}`
    : 'Hoy no hay recomendación que alcance el filtro del 50%.';
  await env.DB.prepare(`DELETE FROM alerts WHERE day=?`).bind(day).run();
  await env.DB.prepare(`INSERT INTO alerts(day,message,created_at) VALUES(?,?,?)`).bind(day, message, new Date().toISOString()).run();
  return report;
}

async function dashboardData(env, day) {
  const reportRow = await env.DB.prepare(`SELECT body FROM reports WHERE day=?`).bind(day).first();
  let report = reportRow ? JSON.parse(reportRow.body) : {
    day, fixtures: [], picks: [], generatedAt: null, source: null,
    diagnostics: { fixturesCount: 0, qualifiedPicks: 0, minimumProbability: MIN_PROBABILITY, model: 'Poisson' }
  };

  const currentKeys = new Set((report.picks || []).map(p => key(p.league, p.date, p.home, p.away)));
  const fixtureKeys = new Set((report.fixtures || []).map(f => key(f.league, f.date, f.home, f.away)));
  const rows = await env.DB.prepare(`SELECT league,match_date,home,away,over25,category,status,goals_home,goals_away
    FROM predictions ORDER BY match_date DESC,id DESC LIMIT 500`).all();
  const all = rows.results || [];
  const mapPrediction = p => ({
    league: p.league, match_date: p.match_date, home: p.home, away: p.away,
    over25: p.over25, category: p.category, status: p.status,
    goals_home: p.goals_home, goals_away: p.goals_away
  });

  // Mostrar como actuales solo las predicciones que pertenecen al informe vigente.
  const current = all.filter(p => p.match_date === day && p.status === 'pending' &&
    (currentKeys.has(key(p.league, p.match_date, p.home, p.away)) ||
     fixtureKeys.has(key(p.league, p.match_date, p.home, p.away)))).map(mapPrediction);

  const upcoming = all.filter(p => p.match_date > day && p.status === 'pending')
    .sort((a, b) => a.match_date.localeCompare(b.match_date) || b.over25 - a.over25)
    .slice(0, 50).map(mapPrediction);

  const overdue = all.filter(p => p.match_date < day && p.status === 'pending')
    .slice(0, 50).map(mapPrediction);

  const settled = all.filter(p => ['acertado', 'fallado', 'anulado'].includes(p.status))
    .slice(0, 50).map(mapPrediction);

  const history = await env.DB.prepare(`SELECT a.day,a.message FROM alerts a
    WHERE a.id=(SELECT MAX(b.id) FROM alerts b WHERE b.day=a.day)
    ORDER BY a.day DESC LIMIT 7`).all();

  return {
    ...report,
    history: history.results || [],
    currentPredictions: current,
    upcomingPredictions: upcoming,
    overduePredictions: overdue,
    performance: await getPerformance(env),
    predictionHistory: settled,
    combinationPerformance: await getCombinationPerformance(env),
    combinations: await getCombinations(env)
  };
}

async function sportsStatus(env) {
  if (!env.API_SPORTS_KEY) return Response.json({ ok: false, message: 'Falta configurar API_SPORTS_KEY' }, { status: 500 });
  const saved = await env.DB.prepare(`SELECT body,created_at FROM api_status_cache WHERE id=1`).first().catch(() => null);
  if (!saved) return Response.json({ ok: null, cached: false, message: 'Estado todavía no consultado. Se evita una llamada automática para proteger el límite de API-SPORTS.' });
  try { return Response.json({ ...JSON.parse(saved.body), cached: true, updatedAt: saved.created_at }); }
  catch { return Response.json({ ok: null, cached: false, message: 'Estado guardado no válido.' }); }
}

const json = (data, status=200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const bytesToHex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2,'0')).join('');
const randomHex = (n=32) => { const b=new Uint8Array(n); crypto.getRandomValues(b); return bytesToHex(b); };
async function digestHex(value) { return bytesToHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))); }
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name:'PBKDF2', salt:new TextEncoder().encode(salt), iterations:100000, hash:'SHA-256' }, key, 256);
  return bytesToHex(bits);
}
async function authUser(req, env) {
  const token=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');
  if (!token) return null;
  const hash=await digestHex(token);
  const row=await env.DB.prepare(`SELECT u.id,u.username FROM app_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(hash,new Date().toISOString()).first();
  return row || null;
}
async function authRoute(req, env, path) {
  await ensureTables(env);
  // El administrador genera PIN de invitación; nunca se expone ADMIN_TOKEN al navegador.
  if (path==='/api/auth/admin/pins' && req.method==='POST') {
    if (!env.ADMIN_TOKEN || req.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`)
      return json({error:'No autorizado.'},401);
    let body; try { body=await req.json(); } catch { return json({error:'Datos no válidos.'},400); }
    const quantity=Math.max(1,Math.min(50,Number(body.quantity)||1));
    const created=[]; const now=new Date().toISOString();
    for(let i=0;i<quantity;i++) {
      const pin=String(crypto.getRandomValues(new Uint32Array(1))[0] % 100000000).padStart(8,'0');
      const pinHash=await digestHex(pin);
      try { await env.DB.prepare('INSERT INTO app_invite_pins(pin_hash,created_at) VALUES(?,?)').bind(pinHash,now).run(); created.push(pin); }
      catch { i--; }
    }
    return json({ok:true,pins:created,message:'Guardá estos PIN: se muestran una sola vez.'});
  }
  if (path==='/api/auth/register' && req.method==='POST') {
    let body; try { body=await req.json(); } catch { return json({error:'Datos no válidos.'},400); }
    const username=String(body.username||'').trim().toLowerCase();
    const password=String(body.password||'');
    const pin=String(body.pin||'').trim();
    if (!/^[a-z0-9_]{4,24}$/.test(username)) return json({error:'El usuario debe tener entre 4 y 24 caracteres: letras, números o guion bajo.'},400);
    if (password.length<10 || password.length>128) return json({error:'La contraseña debe tener entre 10 y 128 caracteres.'},400);
    if (!/^\d{8}$/.test(pin)) return json({error:'Ingresá el PIN único de 8 dígitos proporcionado por el administrador.'},400);
    const existing=await env.DB.prepare('SELECT id FROM app_users WHERE username=?').bind(username).first();
    if (existing) return json({error:'Ese nombre de usuario ya está registrado.'},409);
    const pinHash=await digestHex(pin);
    const pinRow=await env.DB.prepare('SELECT id FROM app_invite_pins WHERE pin_hash=? AND consumed_at IS NULL').bind(pinHash).first();
    if (!pinRow) return json({error:'PIN inválido, vencido o ya utilizado. Solicitá otro al administrador.'},403);
    const count=await env.DB.prepare('SELECT COUNT(*) n FROM app_users').first();
    if (Number(count?.n||0)>=100) return json({error:'Se alcanzó el máximo de cuentas habilitadas.'},403);
    const salt=randomHex(16), hash=await passwordHash(password,salt), now=new Date().toISOString();
    const consumed=await env.DB.prepare('UPDATE app_invite_pins SET consumed_at=? WHERE id=? AND consumed_at IS NULL').bind(now,pinRow.id).run();
    if (!consumed.meta || consumed.meta.changes!==1) return json({error:'Este PIN ya fue utilizado. Solicitá otro al administrador.'},403);
    try {
      await env.DB.prepare('INSERT INTO app_users(username,password_hash,password_salt,created_at) VALUES(?,?,?,?)').bind(username,hash,salt,now).run();
      await env.DB.prepare('UPDATE app_invite_pins SET consumed_by=(SELECT id FROM app_users WHERE username=?) WHERE id=?').bind(username,pinRow.id).run();
    }
    catch { return json({error:'Ese nombre de usuario ya está registrado.'},409); }
    return await createSession(env, username);
  }
  if (path==='/api/auth/login' && req.method==='POST') {
    let body; try { body=await req.json(); } catch { return json({error:'Datos no válidos.'},400); }
    const username=String(body.username||'').trim().toLowerCase(), password=String(body.password||'');
    const row=await env.DB.prepare('SELECT username,password_hash,password_salt FROM app_users WHERE username=?').bind(username).first();
    if (!row || !password || await passwordHash(password,row.password_salt)!==row.password_hash) return json({error:'Usuario o contraseña incorrectos.'},401);
    return await createSession(env,username);
  }
  if (path==='/api/auth/me' && req.method==='GET') {
    const user=await authUser(req,env); return user?json({ok:true,user}):json({error:'Sesión no válida.'},401);
  }
  if (path==='/api/auth/logout' && req.method==='POST') {
    const token=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');
    if(token) await env.DB.prepare('DELETE FROM app_sessions WHERE token_hash=?').bind(await digestHex(token)).run();
    return json({ok:true});
  }
  return json({error:'Ruta no disponible.'},404);
}
async function createSession(env, username) {
  const token=randomHex(32), now=new Date(), expires=new Date(now.getTime()+30*86400000).toISOString();
  const user=await env.DB.prepare('SELECT id,username FROM app_users WHERE username=?').bind(username).first();
  await env.DB.prepare('INSERT INTO app_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').bind(await digestHex(token),user.id,expires,now.toISOString()).run();
  return json({ok:true,token,expiresAt:expires,user});
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/auth/')) return authRoute(req, env, url.pathname);
    if (url.pathname.startsWith('/api/')) {
      await ensureTables(env);
      if (!(await authUser(req, env))) return json({ error: 'Iniciá sesión para continuar.' }, 401);
    }
    if (url.pathname === '/api/sports-status' && req.method === 'GET') return sportsStatus(env);
    if (url.pathname === '/api/catalogs' && req.method === 'GET') {
      await ensureTables(env);
      return Response.json(await apiCatalogs(env));
    }
    if (url.pathname === '/api/health') return Response.json({ ok: true, app: 'GolStats PY' });
    if (url.pathname === '/api/config') return Response.json({ vapidPublicKey: '' });
    if (url.pathname === '/api/subscribe' && req.method === 'POST')
      return new Response('Las notificaciones push todavía no están habilitadas.', { status: 503 });

    if (url.pathname === '/api/today' && req.method === 'GET') {
      await ensureTables(env);
      const day = pyDay();
      const existing = await env.DB.prepare(`SELECT created_at FROM reports WHERE day=?`).bind(day).first();
      const forceRefresh = url.searchParams.get('refresh') === '1';
      let refresh = forceRefresh || !existing;
      if (existing && !forceRefresh) {
        const timestamp = Date.parse(existing.created_at);
        refresh = !Number.isFinite(timestamp) || Date.now() - timestamp > REPORT_MAX_AGE_MS;
      }
      if (refresh) {
        try { await build(env, { force: forceRefresh }); }
        catch (error) { console.log('Error al actualizar informe:', String(error)); }
      }
      try { await settleAllPending(env); } catch (error) { console.log('Liquidación automática pendiente:', String(error)); }
      return Response.json(await dashboardData(env, day));
    }

    if (url.pathname === '/api/performance' && req.method === 'GET') {
      await ensureTables(env);
      const days = Number(url.searchParams.get('days'));
      if ([7, 30].includes(days)) return Response.json(await getPeriodPerformance(env, days));
      return Response.json({ predictions: await getPerformance(env),
        combinations: await getCombinationPerformance(env) });
    }

    if (url.pathname === '/api/combinations') {
      await ensureTables(env);
      if (req.method === 'GET') {
        return Response.json({
        combinations: await getCombinations(env),
        performance: await getCombinationPerformance(env)
      });
      }
      if (req.method === 'POST') {
        try {
          const value = await createCombination(env, await req.json());
          return Response.json({ ok: true, combination: value }, { status: 201 });
        } catch (error) {
          return Response.json({ ok: false, error: error.message || 'No se pudo guardar la combinación.' }, { status: 400 });
        }
      }
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (url.pathname === '/api/settle' && req.method === 'POST') {
      if (!env.ADMIN_TOKEN || req.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`)
        return new Response('Unauthorized', { status: 401 });
      try { return Response.json(await settleAllPending(env)); }
      catch (error) {
        console.log('Error al liquidar resultados:', String(error));
        return Response.json({ ok: false, error: 'No se pudieron actualizar los resultados.' }, { status: 500 });
      }
    }

    if (url.pathname === '/api/run' && req.method === 'POST') {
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
    ctx.waitUntil((async () => { await build(env); await settleAllPending(env); })());
  }
};
