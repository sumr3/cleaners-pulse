/* ---- CleanPulse server pull: POS -> database. Read-only toward the POS. ---- */
import { createClient } from 'npm:@supabase/supabase-js@2';

const COOLDOWN_MS = 5 * 60 * 1000;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// The company's local date and hour (24-hour clock).
function localNow(tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
// Pulse Check: the pay week so far, through yesterday (the last full day). dayIndex 6 = yesterday closed the week.
function weekSoFar(tz, weekStartsOn) {
  const day = addDays(localNow(tz).ymd, -1);
  const idx = (new Date(day + 'T12:00:00Z').getUTCDay() - weekStartsOn + 7) % 7;
  return { start: addDays(day, -idx), end: day, dayIndex: idx };
}
function apiUrlOf(raw) {
  let u = String(raw || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  u = u.replace(/\/+$/, '');
  if (!/\/graphql$/i.test(u)) u += '/graphql';
  return u;
}
function taskMap(settings) {
  if (settings.taskToDept && Object.keys(settings.taskToDept).length) return settings.taskToDept;
  const m = {};
  for (const d of settings.depts || []) for (const c of String(d.c || '').split(/[,;]/)) if (c.trim()) m[c.trim()] = d.n;
  return m;
}

async function connect(admin, cid) {
  const { data: sc } = await admin.from('pos_connections').select('api_url').eq('company_id', cid).maybeSingle();
  const apiUrl = apiUrlOf(sc && sc.api_url);
  if (!apiUrl) throw new Error('Add your POS API address on Connect your POS first.');
  const { data: key, error } = await admin.rpc('get_pos_key', { c: cid });
  if (error || !key) throw new Error('Save your POS API key on Connect your POS first.');
  return { apiUrl, apiKey: key };
}

async function testCompany(admin, cid) {
  const conn = await connect(admin, cid);
  const t = await testConnection(conn);
  const { data: codes } = await admin.from('report_codes').select('report_key,report_id').eq('company_id', cid);
  const reports = [];
  if (t.ok) for (const r of codes || []) {
    const c = await checkReport(conn, r.report_id);
    reports.push({ key: r.report_key, ok: c.ok, title: c.title || '', error: c.error || '' });
    if (c.ok) await admin.from('report_codes').update({ pos_title: c.title }).eq('company_id', cid).eq('report_key', r.report_key);
  }
  await admin.from('pos_connections').update({ last_test: { at: new Date().toISOString(), ok: t.ok, error: t.error || '', stores: t.stores || [] } }).eq('company_id', cid);
  return { ok: t.ok, error: t.error || '', subdomain: t.subdomain || '', stores: t.stores || [], reports };
}

async function pullCompany(admin, cid, weekStart, opts = {}) {
  // Cooldown: one pull every 5 minutes per company, so nobody burns through POS API calls. The nightly job skips it.
  const { data: last } = await admin.from('pull_log').select('run_at').eq('company_id', cid).order('run_at', { ascending: false }).limit(1).maybeSingle();
  if (last && !opts.nightly) {
    const wait = Math.ceil((Date.parse(last.run_at) + COOLDOWN_MS - Date.now()) / 1000);
    if (wait > 0) return { cooldown: true, wait_seconds: wait, error: `Fresh numbers are still drying. Try again in ${Math.ceil(wait / 60)} min.` };
  }
  const { data: co, error: ce } = await admin.from('companies').select('time_zone,week_starts_on,settings').eq('id', cid).single();
  if (ce) throw new Error('Company not found.');
  const settings = co.settings || {};
  const conn = await connect(admin, cid);
  const { data: codeRows } = await admin.from('report_codes').select('report_key,report_id').eq('company_id', cid);
  const code = Object.fromEntries((codeRows || []).map((r) => [r.report_key, r.report_id]));
  const tz = co.time_zone || 'America/Chicago';
  const wk = opts.pulse ? weekSoFar(tz, co.week_starts_on ?? 1) : weekStart ? { start: weekStart, end: addDays(weekStart, 6) } : lastPayWeek(new Date(), co.week_starts_on ?? 1);
  const s = isoInZone(wk.start, '00:00:00', tz), e = isoInZone(wk.end, '23:59:59', tz);
  const { data: ppl } = await admin.from('people').select('name,employee_code,last_first,pay_type,ignore_clock_ins').eq('company_id', cid);
  const L = {
    otThreshold: settings.otThreshold ?? 40,
    taskToDept: taskMap(settings),
    people: Object.fromEntries((ppl || []).map((p) => [p.name, { code: p.employee_code, lastFirst: p.last_first, type: p.pay_type, ignoreClockIns: p.ignore_clock_ins }]))
  };
  const result = { week: wk, done: [], skipped: [], errors: [], unmapped: [], newPeople: [] };
  const log = (kind, status, detail) => admin.from('pull_log').insert({ company_id: cid, week_start: wk.start, kind, status, detail });
  const replace = async (table, rows, extra = {}) => {
    let q = admin.from(table).delete().eq('company_id', cid).eq('week_start', wk.start);
    for (const [k, v] of Object.entries(extra)) q = q.eq(k, v);
    const d = await q; if (d.error) throw new Error(d.error.message);
    for (let i = 0; i < rows.length; i += 500) { const r = await admin.from(table).insert(rows.slice(i, i + 500)); if (r.error) throw new Error(r.error.message); }
  };

  // Hours: a punch report gives clock-in details and overtime by the last labor code; a summary report gives weekly totals.
  const hoursKey = code.punches ? 'punches' : code.hours ? 'hours' : '';
  if (hoursKey) {
    try {
      const rep = await fetchReport(conn, code[hoursKey], s, e);
      let grid, punches = [];
      if (isPunchReport(rep)) {
        punches = splitPunches(punchesFlexible(rep, wk.start, wk.end), L);
        grid = splitOvertime(punchesFlexible(rep, wk.start, wk.end), L);
      } else {
        grid = hoursFromSummary(rep, wk.start, (p) => { const who = matchPerson(p, L); return (L.people[who] || {}).ignoreClockIns ? '' : who; }, (t) => deptOf(t, '', L));
      }
      await replace('weekly_grid', grid.map((g) => ({ company_id: cid, week_start: wk.start, person: g.person, dept: g.dept, task: g.task, reg_hours: g.reg, ot_hours: g.ot, source: 'pos' })), { source: 'pos' });
      await replace('weekly_punches', punches.map((p) => ({ company_id: cid, week_start: wk.start, person: p.person, dept: p.dept, task: p.task, start_at: p.start, end_at: p.end || null, hours: p.hours, reg_hours: p.reg, ot_hours: p.ot })));
      const known = new Set((ppl || []).map((p) => p.name.toLowerCase()));
      result.newPeople = [...new Set(grid.map((g) => g.person))].filter((n) => !known.has(n.toLowerCase()));
      result.unmapped = [...new Set(grid.filter((g) => g.dept === 'Unmapped').map((g) => g.task))];
      result.done.push(`hours: ${grid.length} rows${punches.length ? `, ${punches.length} clock-ins` : ''}`);
      await log('hours', 'ok', `${grid.length} rows`);
    } catch (err) { result.errors.push('hours: ' + err.message); await log('hours', 'error', err.message); }
  } else result.skipped.push('hours');

  for (const kind of ['assembled', 'incoming']) {
    if (!code[kind]) { result.skipped.push(kind + ' sales'); continue; }
    try {
      const rep = await fetchReport(conn, code[kind], s, e);
      const rows = salesFlexible(rep, wk.start, settings.routeLabel || 'Routes');
      await replace('weekly_sales', rows.map((r) => ({ company_id: cid, week_start: wk.start, kind, dept: r.dept, store: r.store, sales: r.sales, source: 'pos' })), { kind });
      result.done.push(`${kind} sales: ${rows.length} rows`); await log(kind, 'ok', `${rows.length} rows`);
    } catch (err) { result.errors.push(kind + ' sales: ' + err.message); await log(kind, 'error', err.message); }
  }
  for (const kind of ['pieces', 'pounds']) {
    if (!code[kind]) { result.skipped.push(kind); continue; }
    try {
      const rep = await fetchReport(conn, code[kind], s, e);
      const o = countsFlexible(rep, wk.start);
      await replace('weekly_counts', Object.entries(o).map(([dept, value]) => ({ company_id: cid, week_start: wk.start, kind, dept, value, source: 'pos' })), { kind });
      result.done.push(`${kind}: ${Object.keys(o).length} departments`); await log(kind, 'ok', `${Object.keys(o).length} departments`);
    } catch (err) { result.errors.push(kind + ': ' + err.message); await log(kind, 'error', err.message); }
  }
  if (code.personpieces) {
    try {
      const rep = await fetchReport(conn, code.personpieces, s, e);
      const rows = personPiecesFlexible(rep, wk.start).map((r) => { const np = nameParts(r.name); return { person: matchPerson({ fullName: np.fullName, lastFirst: np.lastFirst }, L), pieces: r.pieces }; });
      const agg = {}; rows.forEach((r) => { agg[r.person] = round2((agg[r.person] || 0) + r.pieces); });
      await replace('weekly_person_pieces', Object.entries(agg).map(([person, pieces]) => ({ company_id: cid, week_start: wk.start, person, pieces, source: 'pos' })), { source: 'pos' });
      result.done.push(`pieces by person: ${Object.keys(agg).length} people`); await log('personpieces', 'ok', `${Object.keys(agg).length} people`);
    } catch (err) { result.errors.push('pieces by person: ' + err.message); await log('personpieces', 'error', err.message); }
  }
  if (opts.pulse && result.done.length) {
    await admin.from('companies').update({ pulse_through: wk.end }).eq('id', cid);
    // Save the week so far as it stood this morning, so the Dashboard can show yesterday and check the projections later.
    try {
      const day = wk.end, snap = [];
      const pick = async (t) => (await admin.from(t).select('*').eq('company_id', cid).eq('week_start', wk.start)).data || [];
      (await pick('weekly_grid')).forEach((r) => snap.push({ src: 'grid', person: r.person, dept: r.dept, kind: r.task, v1: r.reg_hours, v2: r.ot_hours }));
      (await pick('weekly_sales')).forEach((r) => snap.push({ src: 'sales', kind: r.kind, dept: r.dept, store: r.store, v1: r.sales }));
      (await pick('weekly_counts')).forEach((r) => snap.push({ src: 'counts', kind: r.kind, dept: r.dept, v1: r.value }));
      await admin.from('pulse_snap').delete().eq('company_id', cid).eq('day', day);
      const rows = snap.map((x) => ({ company_id: cid, week_start: wk.start, day, src: x.src, kind: x.kind || '', person: x.person || '', dept: x.dept || '', store: x.store || '', v1: x.v1 || 0, v2: x.v2 || 0 }));
      for (let i = 0; i < rows.length; i += 500) await admin.from('pulse_snap').insert(rows.slice(i, i + 500));
    } catch (_) { /* the snapshot is a nice-to-have; the pull itself already succeeded */ }
  }
  // A full-week pull made after the time-card approval time counts as official, even when the owner presses Pull now.
  if (!opts.pulse && !weekStart) { const ap = settings.approval || { day: 2, hour: 13 }, n = localNow(tz); let d = addDays(wk.end, 1); while (new Date(d + 'T12:00:00Z').getUTCDay() !== +ap.day) d = addDays(d, 1); if (n.ymd > d || (n.ymd === d && n.hour >= +ap.hour)) opts.official = true; }
  if (opts.official && result.done.length) await admin.from('official_weeks').upsert({ company_id: cid, week_start: wk.start, marked_at: new Date().toISOString() });
  return result;
}

// Weekly summary email: department labor % and pieces per hour only. No pay, no names. Needs RESEND_API_KEY and EMAIL_FROM secrets.
async function weeklyEmail(admin, cid, wk) {
  const key = Deno.env.get('RESEND_API_KEY'), from = Deno.env.get('EMAIL_FROM');
  const { data: co } = await admin.from('companies').select('name,settings').eq('id', cid).single();
  const to = (((co || {}).settings || {}).weeklyEmail || {}).to || [];
  if (!to.length) return 'no recipients';
  if (!key || !from) return 'email not set up';
  const st = co.settings || {}, depts = st.depts || [];
  const q = async (t) => (await admin.from(t).select('*').eq('company_id', cid).eq('week_start', wk.start)).data || [];
  const [grid, sales, counts, ppl] = await Promise.all([q('weekly_grid'), q('weekly_sales'), q('weekly_counts'), admin.from('people').select('name,rate,pay_type,weekly_salary,home_dept,active').eq('company_id', cid).then((r) => r.data || [])]);
  const P = Object.fromEntries(ppl.map((p) => [p.name.toLowerCase(), p])), out = new Set((st.sentOut || []).map((x) => x.toLowerCase()));
  const mapD = (n) => { const x = String(n || '').trim().toLowerCase(); const d = depts.find((d) => (d.sd ? String(d.sd).split(',') : [d.n]).some((y) => y.trim().toLowerCase() === x)); return d ? d.n : null; };
  const isR = (n) => /route/i.test(n || '');
  const rows = depts.map((d) => {
    let h = 0, w = 0;
    grid.filter((g) => g.dept === d.n).forEach((g) => { h += +g.reg_hours + +g.ot_hours; const p = P[g.person.toLowerCase()]; if (p && p.pay_type !== 'Salary') w += g.reg_hours * p.rate + g.ot_hours * p.rate * 1.5; });
    ppl.filter((p) => p.active && p.pay_type === 'Salary' && p.home_dept === d.n).forEach((p) => { w += +p.weekly_salary || 0; });
    const b = String(d.b || 'Assembled').toLowerCase();
    const sv = sales.filter((x) => (b === 'incoming' ? x.kind === 'incoming' && (isR(d.n) ? isR(x.store) : !isR(x.store)) : x.kind === 'assembled' && !out.has(String(x.dept).toLowerCase()) && (b === 'all sales' || mapD(x.dept) === d.n))).reduce((a, x) => a + +x.sales, 0);
    const u = counts.filter((c) => c.kind === (d.m === 'Pounds' ? 'pounds' : 'pieces') && mapD(c.dept) === d.n).reduce((a, c) => a + +c.value, 0);
    return { n: d.n, pct: sv ? w / sv * 100 : null, g: d.g, ph: d.m !== '—' && u && h ? u / h : null, pg: d.pg, lb: d.m === 'Pounds' };
  });
  const cell = 'padding:6px 10px;border-bottom:1px solid #E6D9DF;text-align:left';
  const html = `<div style="font-family:Arial,sans-serif;color:#263B33"><h2 style="margin:0 0 4px">${co.name}: week of ${wk.start}</h2><p style="color:#56695F;margin:0 0 12px">Official numbers, after time cards were approved.</p>` +
    `<table style="border-collapse:collapse"><tr><th style="${cell}">Department</th><th style="${cell}">Labor %</th><th style="${cell}">Goal</th><th style="${cell}">Per labor hr</th><th style="${cell}">Goal</th></tr>` +
    rows.map((r) => `<tr><td style="${cell}">${r.n}</td><td style="${cell};color:${r.pct != null && r.g && r.pct > r.g ? '#A33' : '#263B33'}">${r.pct == null ? '' : r.pct.toFixed(1) + '%'}</td><td style="${cell}">${r.g ? r.g + '%' : ''}</td><td style="${cell}">${r.ph == null ? '' : r.ph.toFixed(1) + (r.lb ? ' lbs' : ' pcs')}</td><td style="${cell}">${r.pg && r.ph != null ? r.pg : ''}</td></tr>`).join('') +
    `</table><p style="color:#56695F;font-size:13px;margin-top:14px">Open CleanPulse and click any number to see the math.</p></div>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, subject: `${co.name}: week of ${wk.start} is official`, html }) });
  return r.ok ? 'sent' : 'email failed: ' + r.status;
}

// Hourly job. Nightly pulls (pull_schedule 'daily'): at local midnight, the week so far.
// Both 'daily' and 'weekly': on the time-card approval day and hour, the finished week, marked Official, then the weekly email.
async function nightly(admin) {
  const { data: cos } = await admin.from('companies').select('id,time_zone,week_starts_on,pull_schedule,settings').in('pull_schedule', ['daily', 'weekly']);
  let ran = 0, failed = 0;
  for (const c of cos || []) {
    const tz = c.time_zone || 'America/Chicago', now = localNow(tz), ap = ((c.settings || {}).approval) || { day: 2, hour: 13 };
    const dow = new Date(now.ymd + 'T12:00:00Z').getUTCDay();
    const jobs = [];
    if (c.pull_schedule === 'daily' && now.hour === 0) jobs.push({ pulse: true, nightly: true });
    if (dow === +ap.day && now.hour === +ap.hour) jobs.push({ official: true, nightly: true });
    for (const o of jobs) {
      try {
        const r = await pullCompany(admin, c.id, null, o); ran++; if (r.errors.length) failed++;
        if (o.official && r.done.length) { const m = await weeklyEmail(admin, c.id, r.week).catch((e) => 'email failed: ' + e.message); await admin.from('pull_log').insert({ company_id: c.id, week_start: r.week.start, kind: 'email', status: m === 'sent' ? 'ok' : 'skipped', detail: m }); }
      } catch (err) { failed++; await admin.from('pull_log').insert({ company_id: c.id, week_start: null, kind: 'nightly', status: 'error', detail: String((err && err.message) || err) }); }
    }
  }
  return { ran, failed };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    let serverKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    try { if (!serverKey) serverKey = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default; } catch (_) { /* no new-style keys */ }
    const admin = createClient(Deno.env.get('SUPABASE_URL'), serverKey, { auth: { persistSession: false } });
    const body = await req.json().catch(() => ({}));
    // The database's hourly job proves itself with a random token kept in Vault. Nobody types or sees it.
    if (body.cron_token) {
      const { data: ok } = await admin.rpc('cron_token_ok', { t: String(body.cron_token) });
      if (ok !== true) return reply({ error: 'Not allowed.' }, 401);
      return reply(await nightly(admin));
    }
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u || !u.user) return reply({ error: 'Please sign in again.' }, 401);
    // Two-step sign-in: if this person turned it on, this session must have passed it.
    let aal = 'aal1';
    try { aal = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal || 'aal1'; } catch (_) { /* unreadable token */ }
    const hasFactor = (u.user.factors || []).some((f) => f.status === 'verified');
    if (hasFactor && aal !== 'aal2') return reply({ error: 'Enter your two-step sign-in code first.' }, 401);
    const cid = body.company_id;
    if (!cid) return reply({ error: 'No company given.' }, 400);
    const { data: m } = await admin.from('memberships').select('role').eq('company_id', cid).eq('user_id', u.user.id).maybeSingle();
    if (!m || m.role !== 'owner') return reply({ error: 'Only the owner can connect or pull from the POS.' }, 403);
    if (body.action === 'test') return reply(await testCompany(admin, cid));
    if (body.action === 'pulse') return reply(await pullCompany(admin, cid, null, { pulse: true }));
    if (body.action === 'backfill') {
      // Older weeks, oldest first, as many as fit in about 100 seconds. The page calls again with "next" until done.
      const ok = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
      if (!ok(body.from) || !ok(body.to) || body.from > body.to) return reply({ error: 'Pick a start and end week.' }, 400);
      const t0 = Date.now(), done = [], errors = [];
      let w = body.from;
      while (w <= body.to && Date.now() - t0 < 100000) {
        try { const r = await pullCompany(admin, cid, w, { nightly: true, official: true }); done.push(w); if (r.errors.length) errors.push(w + ': ' + r.errors.join('; ')); }
        catch (err) { errors.push(w + ': ' + String((err && err.message) || err)); }
        w = addDays(w, 7);
      }
      return reply({ done, errors, next: w <= body.to ? w : null });
    }
    if (body.week_start && !/^\d{4}-\d{2}-\d{2}$/.test(body.week_start)) return reply({ error: 'Bad week.' }, 400);
    return reply(await pullCompany(admin, cid, body.week_start));
  } catch (err) {
    return reply({ error: String((err && err.message) || err) }, 500);
  }
});
