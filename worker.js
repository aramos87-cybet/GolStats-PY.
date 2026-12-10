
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
      } else {
        q = !q;
      }
    } else if (c === ',' && !q) {
      r.push(v);
      v = '';
    } else if ((c === '\n' || c === '\r') && !q) {
      if (c === '\r' && s[i + 1] === '\n') i++;
      r.push(v);
      if (r.some(x => x !== '')) a.push(r);
      r = [];
      v = '';
    } else {
      v += c;
    }
  }

  r.push(v);
  if (r.some(x => x !== '')) a.push(r);

  const h = a.shift() || [];
  return a.map(x =>
    Object.fromEntries(h.map((k, i) => [k, x[i] ?? '']))
  );
}

async function csv(folder, type) {
  const response = await fetch(
    `${BASE}${folder}/${type}_2627.csv`
  );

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
      if (i + j <= 2) {
        under += pois(i, lh) * pois(j, la);
      }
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
  const lastDay = getLastDay(day);
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

const pyDay = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Asuncion',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

const getLastDay = (day) => {
  const endDate = new Date(`${day}T12:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + 6);
  return endDate.toISOString().slice(0, 10);
};

async function build(env) {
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

for (const f of fx.filter(x => x.date >= day && x.date <= lastDay)) {
        fixtures.push({ league, ...f });

        const model = predict(f.home, f.away, rs);

        if (model && model.over25 >= 60) {
          picks.push({
            league,
            ...f,
            ...model,
            fairOdds: (100 / model.over25).toFixed(2)
          });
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
      const day = pyDay();

      const report = await env.DB.prepare(
        'SELECT body FROM reports WHERE day = ?'
      ).bind(day).first();

      const history = await env.DB.prepare(
        'SELECT day,message FROM alerts ORDER BY id DESC LIMIT 7'
      ).all();

      return Response.json({
        ...(report
          ? JSON.parse(report.body)
          : {
              day,
              fixtures: [],
              picks: [],
              generatedAt: null
            }),
        history: history.results || []
      });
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
