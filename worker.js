
const LEAGUES = [
  ['Premier League', 'ENG_1_premier-league'],
  ['La Liga', 'ESP_1_la-liga'],
  ['Serie A', 'ITA_1_serie-a'],
  ['Bundesliga', 'GER_1_bundesliga'],
  ['Ligue 1', 'FRA_1_ligue-1'],
  ['Eredivisie', 'NED_1_eredivisie'],
  ['Primeira Liga', 'POR_1_primeira-liga'],
  ['Champions League', 'UEFA_1_champions-league'],
  ['Brasileirao', 'BRA_1_serie-a'],
  ['MLS', 'USA_1_mls'],
  ['Argentina', 'ARG_1_primera-division']
];

const BASE = 'https://raw.githubusercontent.com/oladeeayo/open-matchday/master/data/';

function parseCSV(s) {
  let a = [], r = [], v = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      if (q && s[i + 1] === '"') {
        v += '"';
        i++;
      } else q = !q;
    } else if (c === ',' && !q) {
      r.push(v);
      v = '';
    } else if ((c === '\n' || c === '\r') && !q) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      r.push(v);
      if (r.some(x => x !== '')) a.push(r);
      r = [];
      v = '';
    } else v += c;
  }
  r.push(v);
  if (r.some(x => x !== '')) a.push(r);
  const h = a.shift() || [];
  return a.map(x =>
    Object.fromEntries(h.map((k, i) => [k, x[i] ?? '']))
  );
}

async function csv(folder, type) {
  const response = await fetch(`${BASE}${folder}/${type}_2627.csv`);
  if (!response.ok) throw new Error('CSV no disponible');
  return parseCSV(await response.text());
}

const avg = a =>
  a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;

const fact = n => {
  let x = 1;
  for (let i = 2; i <= n; i++) x *= i;
  return x;
};

const pois = (k, l) =>
  Math.exp(-l) * Math.pow(l, k) / fact(k);

function predict(home, away, results) {
  const h = results
    .filter(x => x.home === home && x.ft_home !== '' && x.ft_away !== '')
    .slice(-8);

  const a = results
    .filter(x => x.away === away && x.ft_home !== '' && x.ft_away !== '')
    .slice(-8);

  if (h.length < 4 || a.length < 4) return null;

  const lh = Math.max(0.25, Math.min(3.5,
    (avg(h.map(x => +x.ft_home)) +
     avg(a.map(x => +x.ft_home))) / 2
  ));

  const la = Math.max(0.25, Math.min(3.5,
    (avg(a.map(x => +x.ft_away)) +
     avg(h.map(x => +x.ft_away))) / 2
  ));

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
    samplesAway: a.length
  };
}

const pyDay = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

const getLastDay = day => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
};

async function ensureTables(env)
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS combinations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      legs TEXT NOT NULL,
      combined_probability REAL NOT NULL,
      fair_odds REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      settled_at TEXT
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_combinations_status
    ON combinations(status)
  `).run();
 {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_key TEXT NOT NULL UNIQUE,
      day TEXT NOT NULL,
      league TEXT NOT NULL,
      match_date TEXT NOT NULL,
      home TEXT NOT NULL,
      away TEXT NOT NULL,
      over25 INTEGER NOT NULL,
      fair_odds TEXT,
      category TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      goals_home INTEGER,
      goals_away INTEGER,
      created_at TEXT NOT NULL,
      settled_at TEXT
    )
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_predictions_status
    ON predictions(status)
  `).run();

  await env.DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_predictions_category
    ON predictions(category)
  `).run();
}

function matchKey(league, date, home, away) {
  return `${league}|${date}|${home}|${away}`;
}

async function savePrediction(env, p, day) {
  const category = Number(p.over25) >= 70
    ? 'conservadora'
    : 'mayor_riesgo';

  await env.DB.prepare(`
    INSERT OR IGNORE INTO predictions
    (match_key,day,league,match_date,home,away,over25,
     fair_odds,category,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pending',?)
  `).bind(
    matchKey(p.league, p.date, p.home, p.away),
    day,
    p.league,
    p.date,
    p.home,
    p.away,
    p.over25,
    p.fairOdds,
    category,
    new Date().toISOString()
  ).run();
}

async function settlePredictions(env, league, results) {
  const pending = await env.DB.prepare(`
    SELECT id,match_date,home,away
    FROM predictions
    WHERE league = ? AND status = 'pending'
  `).bind(league).all();

  for (const p of pending.results || []) {
    const result = results.find(x =>
      x.date === p.match_date &&
      x.home === p.home &&
      x.away === p.away &&
      x.ft_home !== '' &&
      x.ft_away !== '' &&
      Number.isFinite(Number(x.ft_home)) &&
      Number.isFinite(Number(x.ft_away))
    );

    if (!result) continue;

    const gh = Number(result.ft_home);
    const ga = Number(result.ft_away);
    const status = gh + ga >= 3 ? 'acertado' : 'fallado';

    await env.DB.prepare(`
      UPDATE predictions
      SET status = ?, goals_home = ?, goals_away = ?, settled_at = ?
      WHERE id = ? AND status = 'pending'
    `).bind(
      status,
      gh,
      ga,
      new Date().toISOString(),
      p.id
    ).run();
  }
}


async function getPerformance(env) {
  const result = await env.DB.prepare(`
    SELECT category, status, COUNT(*) AS total
    FROM predictions
    GROUP BY category, status
  `).all();

  const stats = {
    conservadora: {
      acertados: 0,
      fallados: 0,
      pendientes: 0,
      porcentaje: null,
      evaluados: 0
    },
    mayor_riesgo: {
      acertados: 0,
      fallados: 0,
      pendientes: 0,
      porcentaje: null,
      evaluados: 0
    }
  };

  for (const row of result.results || []) {
    const s = stats[row.category];
    if (!s) continue;

    const estado = String(row.status).toLowerCase();

    if (estado === "acertado" || estado === "acertados" || estado === "won") {
      s.acertados += Number(row.total);
    } else if (estado === "fallado" || estado === "fallados" || estado === "lost") {
      s.fallados += Number(row.total);
    } else if (estado === "pendiente" || estado === "pendientes" || estado === "pending") {
      s.pendientes += Number(row.total);
    }
  }

  for (const s of Object.values(stats)) {
    s.evaluados = s.acertados + s.fallados;
    s.porcentaje = s.evaluados
      ? Math.round((s.acertados / s.evaluados) * 100)
      : null;
  }

  return stats;
}


async function build(env) {
  await ensureTables(env);

  const day = pyDay();
  const lastDay = getLastDay(day);
  const fixtures = [];
  const picks = [];

  for (const [league, folder] of LEAGUES) {
    try {
      const [fx, rs] = await Promise.all([
        csv(folder, 'fixtures'),
        csv(folder, 'results')
      ]);

      await settlePredictions(env, league, rs);

      for (const f of fx.filter(x =>
        x.date >= day && x.date <= lastDay
      )) {
        fixtures.push({ league, ...f });

        const model = predict(f.home, f.away, rs);

        if (model && model.over25 >= 60) {
          const p = {
            league,
            ...f,
            ...model,
            fairOdds: (100 / model.over25).toFixed(2)
          };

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
    fixtures,
    picks: picks.slice(0, 5)
  };

  await env.DB.prepare(
    'INSERT OR REPLACE INTO reports(day,body,created_at) VALUES(?,?,?)'
  ).bind(
    day,
    JSON.stringify(report),
    report.generatedAt
  ).run();

  const message = picks.length
    ? `Oportunidades virtuales: ${picks.slice(0, 3)
        .map(p => `${p.home} vs ${p.away} (${p.over25}% Más de 2.5)`)
        .join('; ')}`
    : 'Hoy no hay recomendación que alcance el filtro del 60%.';

  await env.DB.prepare(
    'INSERT INTO alerts(day,message,created_at) VALUES(?,?,?)'
  ).bind(day, message, new Date().toISOString()).run();

  return report;
}

async function dashboardData(env, day) {
  const report = await env.DB.prepare(
    'SELECT body FROM reports WHERE day = ?'
  ).bind(day).first();

  const history = await env.DB.prepare(
    'SELECT day,message FROM alerts ORDER BY id DESC LIMIT 7'
  ).all();

  const predictions = await env.DB.prepare(`
    SELECT league,match_date,home,away,over25,category,
           status,goals_home,goals_away
    FROM predictions
    ORDER BY match_date DESC, id DESC
    LIMIT 50
  `).all();

  return {
    ...(report
      ? JSON.parse(report.body)
      : { day, fixtures: [], picks: [], generatedAt: null }),
    history: history.results || [],
    performance: await getPerformance(env),
    predictionHistory: predictions.results || []
  };
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);

    if (u.pathname === '/api/health') {
      return Response.json({ ok: true, app: 'GolStats PY' });
    }

    if (u.pathname === '/api/config') {
      return Response.json({ vapidPublicKey: '' });
    }

    if (u.pathname === '/api/subscribe' && req.method === 'POST') {
      return new Response(
        'Las notificaciones push todavía no están habilitadas.',
        { status: 503 }
      );
    }

    if (u.pathname === '/api/today') {
      await ensureTables(env);
      return Response.json(await dashboardData(env, pyDay()));
    }

    if (u.pathname === '/api/performance') {
      await ensureTables(env);
      return Response.json(await getPerformance(env));
    }

    if (u.pathname === '/api/run' && req.method === 'POST') {
      if (
        !env.ADMIN_TOKEN ||
        req.headers.get('authorization') !== `Bearer ${env.ADMIN_TOKEN}`
      ) {
        return new Response('Unauthorized', { status: 401 });
      }

      return Response.json(await build(env));
    }

    return env.ASSETS.fetch(req);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(build(env));
  }
};
