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
  // Find the owner's saved reports by name, so nobody has to copy report codes by hand. Codes the owner already set are kept.
  let found = {}, defs = [];
  if (t.ok) {
    const L = await listReports(conn);
    if (L.ok) {
      found = matchReports(L.reports);
      // Same name saved more than once: keep the copy that actually returns rows.
      for (const [k, v] of Object.entries(found)) {
        if (v.count < 2) continue;
        let best = null;
        for (const r of L.reports.filter((x) => x.title === v.title)) {
          try { const q = await posRequest(conn, 'query ($id: String!) { business { getReport(id: $id, limit: 1) { totalCount } } }', { id: r.id }); const n = (JSON.parse(q.body).data.business.getReport || {}).totalCount || 0; if (!best || n > best.n) best = { id: r.id, n }; } catch (_) { /* skip a copy that errors */ }
        }
        if (best) found[k] = { ...v, id: best.id };
      }
      const { data: have } = await admin.from('report_codes').select('report_key').eq('company_id', cid);
      const set = new Set((have || []).map((x) => x.report_key));
      if (found.punches) delete found.hours; // punches give hours and overtime by task, so the weekly summary isn't needed
      for (const [k, v] of Object.entries(found)) if (!set.has(k)) await admin.from('report_codes').insert({ company_id: cid, report_key: k, report_id: v.id, pos_title: v.title });
      defs = L.reports.filter((r) => Object.values(found).some((f) => f.id === r.id)).map((r) => ({ id: r.id, title: r.title, config: r.config }));
    }
  }
  const { data: codes } = await admin.from('report_codes').select('report_key,report_id').eq('company_id', cid);
  const reports = [];
  if (t.ok) for (const r of codes || []) {
    const c = await checkReport(conn, r.report_id);
    reports.push({ key: r.report_key, ok: c.ok, title: c.title || '', error: c.error || '' });
    if (c.ok) await admin.from('report_codes').update({ pos_title: c.title }).eq('company_id', cid).eq('report_key', r.report_key);
  }
  const warnings = [];
  const pid = ((codes || []).find((c) => c.report_key === 'punches') || {}).report_id;
  if (t.ok && pid) {
    const { data: co } = await admin.from('companies').select('time_zone,week_starts_on').eq('id', cid).single();
    if (!(await punchesFollowDates(conn, pid, (co && co.time_zone) || 'America/Chicago', (co && co.week_starts_on) ?? 1))) warnings.push(DATE_LOCK_MSG.replace(' Hours already saved were kept.', ''));
  }
  await admin.from('pos_connections').update({ last_test: { at: new Date().toISOString(), ok: t.ok, error: t.error || '', stores: t.stores || [], defs, warnings } }).eq('company_id', cid);
  return { ok: t.ok, error: t.error || '', warnings, subdomain: t.subdomain || '', stores: t.stores || [], reports, found: Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.title + (v.count > 1 ? ' (' + v.count + ' with this name; picked one)' : '')])) };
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
      let grid, punches = [], raw = [];
      if (isPunchReport(rep)) {
        raw = punchesFlexible(rep, wk.start, wk.end);
        // Rows came back, but none in the week asked for: the saved report has its own fixed date range.
        if (rep.rows.length && !raw.length) throw new Error(DATE_LOCK_MSG);
        punches = splitPunches(raw, L);
        grid = splitOvertime(raw, L);
      } else {
        grid = hoursFromSummary(rep, wk.start, (p) => { const who = matchPerson(p, L); return (L.people[who] || {}).ignoreClockIns ? '' : who; }, (t) => deptOf(t, '', L));
      }
      if (!grid.length) throw new Error('No hours came back for this week. Hours already saved were kept.');
      await replace('weekly_grid', grid.map((g) => ({ company_id: cid, week_start: wk.start, person: g.person, dept: g.dept, task: g.task, reg_hours: g.reg, ot_hours: g.ot, source: 'pos' })), { source: 'pos' });
      await replace('weekly_punches', punches.map((p) => ({ company_id: cid, week_start: wk.start, person: p.person, dept: p.dept, task: p.task, start_at: p.start, end_at: p.end || null, hours: p.hours, reg_hours: p.reg, ot_hours: p.ot })));
      const known = new Set((ppl || []).map((p) => p.name.toLowerCase()));
      result.newPeople = [...new Set(grid.map((g) => g.person))].filter((n) => n && n !== 'Unknown' && !known.has(n.toLowerCase()));
      // Add everyone who clocked in and isn't in People yet, with their POS employee code so payroll can match them.
      // Pay rates are never guessed: they come from payroll (upload or the Claude connector) or are typed in.
      if (result.newPeople.length) {
        const info = {}, tempCode = String(settings.tempCode || 'temp').toLowerCase();
        for (const r of raw) { const who = matchPerson(r, L); if (!info[who]) info[who] = r; }
        const add = result.newPeople.map((n) => { const r = info[n] || {}, isTemp = String(r.employeeCode || '').toLowerCase() === tempCode;
          return { company_id: cid, name: n, full_name: r.fullName || null, employee_code: isTemp ? null : (r.employeeCode || null), last_first: r.lastFirst || null,
            pay_type: isTemp ? 'Temp' : 'Hourly', rate: isTemp && settings.tempRate?.reg ? settings.tempRate.reg : null, active: true }; });
        const ins = await admin.from('people').upsert(add, { onConflict: 'company_id,name', ignoreDuplicates: true });
        if (ins.error) result.errors.push('people: ' + ins.error.message); else result.done.push(`people: added ${add.length}`);
      }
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
      if (!rows.length) throw new Error('No sales came back for this week. Numbers already saved were kept.');
      await replace('weekly_sales', rows.map((r) => ({ company_id: cid, week_start: wk.start, kind, dept: r.dept, store: r.store, sales: r.sales, source: 'pos' })), { kind });
      result.done.push(`${kind} sales: ${rows.length} rows`); await log(kind, 'ok', `${rows.length} rows`);
    } catch (err) { result.errors.push(kind + ' sales: ' + err.message); await log(kind, 'error', err.message); }
  }
  for (const kind of ['pieces', 'pounds']) {
    if (!code[kind]) { result.skipped.push(kind); continue; }
    try {
      const rep = await fetchReport(conn, code[kind], s, e);
      const o = countsFlexible(rep, wk.start);
      if (!Object.keys(o).length) throw new Error('Nothing came back for this week. Numbers already saved were kept.');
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
// Department lines for emails: same rules as the app (sales base, left-out departments and stores, sent-out sales).
function emailRows(st, grid, sales, counts, ppl, salaryShare) {
  const depts = (st.depts || []).filter((d) => !d.x), out = new Set((st.sentOut || []).map((x) => x.toLowerCase())), xs = new Set((st.excludeStores || []).map((x) => x.toLowerCase()));
  const P = Object.fromEntries(ppl.map((p) => [p.name.toLowerCase(), p]));
  const mapD = (n) => { const x = String(n || '').trim().toLowerCase(); const d = depts.find((d) => (d.sd ? String(d.sd).split(',') : [d.n]).some((y) => y.trim().toLowerCase() === x)); return d ? d.n : null; };
  const isR = (n) => n === (st.routeLabel || 'Routes') || /route/i.test(n || '');
  const ok = (x) => !xs.has(String(x.store || '').trim().toLowerCase());
  const S = (f) => sales.filter((x) => ok(x) && f(x)).reduce((a, x) => a + +x.sales, 0);
  const salesOf = (d) => {
    const b = String(d.b || 'Assembled').toLowerCase();
    if (b.startsWith('no sales')) return 0;
    if (b === 'incoming: stores') return S((x) => x.kind === 'incoming' && !isR(x.store));
    if (b === 'incoming: routes') return S((x) => x.kind === 'incoming' && isR(x.store));
    if (b === 'incoming: all') return S((x) => x.kind === 'incoming');
    if (b === 'incoming') return S((x) => x.kind === 'incoming' && (isR(d.n) ? isR(x.store) : !isR(x.store)));
    return S((x) => x.kind === 'assembled' && !out.has(String(x.dept).toLowerCase()) && (b === 'all sales' || b === 'produced sales' || mapD(x.dept) === d.n));
  };
  let TW = 0;
  const rows = depts.map((d) => {
    let h = 0, w = 0;
    grid.filter((g) => g.dept === d.n).forEach((g) => { h += +g.reg_hours + +g.ot_hours; const p = P[String(g.person).toLowerCase()]; if (p && p.pay_type !== 'Salary') w += g.reg_hours * p.rate + g.ot_hours * p.rate * 1.5; });
    ppl.filter((p) => p.active && p.pay_type === 'Salary' && p.home_dept === d.n).forEach((p) => { w += (+p.weekly_salary || 0) * salaryShare; });
    TW += w;
    const sv = salesOf(d);
    const u = counts.filter((c) => c.kind === (d.m === 'Pounds' ? 'pounds' : 'pieces') && mapD(c.dept) === d.n).reduce((a, c) => a + +c.value, 0);
    return { n: d.n, h, pct: sv ? w / sv * 100 : null, g: d.g, ph: d.m && d.m !== '—' && u && h ? u / h : null, pg: d.pg, lb: d.m === 'Pounds' };
  });
  const inc = S((x) => x.kind === 'incoming');
  return { rows, total: inc ? TW / inc * 100 : null };
}
function emailTable(R) {
  const cell = 'padding:6px 10px;border-bottom:1px solid #E6D9DF;text-align:left';
  return `<table style="border-collapse:collapse"><tr><th style="${cell}">Department</th><th style="${cell}">Paid hours</th><th style="${cell}">Labor %</th><th style="${cell}">Goal</th><th style="${cell}">Per labor hr</th><th style="${cell}">Goal</th></tr>` +
    R.rows.map((r) => `<tr><td style="${cell}">${r.n}</td><td style="${cell}">${r.h ? r.h.toFixed(1) : ''}</td><td style="${cell};color:${r.pct != null && r.g && r.pct > r.g ? '#A33' : '#263B33'}">${r.pct == null ? '' : r.pct.toFixed(1) + '%'}</td><td style="${cell}">${r.g ? r.g + '%' : ''}</td><td style="${cell}">${r.ph == null ? '' : r.ph.toFixed(1) + (r.lb ? ' lbs' : ' pcs')}</td><td style="${cell}">${r.pg && r.ph != null ? r.pg : ''}</td></tr>`).join('') +
    (R.total != null ? `<tr><td style="${cell}"><b>Total payroll vs. incoming sales</b></td><td style="${cell}"></td><td style="${cell}"><b>${R.total.toFixed(1)}%</b></td><td style="${cell}" colspan="3"></td></tr>` : '') + '</table>';
}
async function sendMail(to, subject, html) {
  const key = Deno.env.get('RESEND_API_KEY'), from = Deno.env.get('EMAIL_FROM');
  if (!to || !to.length) return 'no recipients';
  if (!key || !from) return 'email not set up';
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, subject, html }) });
  return r.ok ? 'sent' : 'email failed: ' + r.status;
}
const wrap = (title, sub, body) => `<div style="font-family:Arial,sans-serif;color:#263B33"><h2 style="margin:0 0 4px">${title}</h2><p style="color:#56695F;margin:0 0 12px">${sub}</p>${body}<p style="color:#56695F;font-size:13px;margin-top:14px">Labor % = gross wages ÷ sales. Open CleanPulse and click any number to see the math.</p></div>`;
async function weeklyEmail(admin, cid, wk) {
  const { data: co } = await admin.from('companies').select('name,settings').eq('id', cid).single();
  const st = (co || {}).settings || {}, we = st.weeklyEmail || {}, to = we.on === true ? (we.to || []) : [];
  if (!to.length) return 'turned off';
  const q = async (t) => (await admin.from(t).select('*').eq('company_id', cid).eq('week_start', wk.start)).data || [];
  const [grid, sales, counts, ppl] = await Promise.all([q('weekly_grid'), q('weekly_sales'), q('weekly_counts'), admin.from('people').select('name,rate,pay_type,weekly_salary,home_dept,active').eq('company_id', cid).then((r) => r.data || [])]);
  const R = emailRows(st, grid, sales, counts, ppl, 1);
  return sendMail(to, `${co.name}: week of ${wk.start} is official`, wrap(`${co.name}: week of ${wk.start}`, 'Official numbers, after time cards were approved.', emailTable(R)));
}
// Daily snapshot (Pulse Check): yesterday and the week so far, from this morning's pull. Unofficial until time cards are approved.
async function dailyEmail(admin, cid, wk) {
  const { data: co } = await admin.from('companies').select('name,settings').eq('id', cid).single();
  const st = (co || {}).settings || {}, de = st.dailyEmail || {}, to = de.on === true ? (de.to || []) : [];
  if (!to.length) return 'no recipients';
  const ppl = (await admin.from('people').select('name,rate,pay_type,weekly_salary,home_dept,active').eq('company_id', cid)).data || [];
  const snap = async (day) => {
    const d = (await admin.from('pulse_snap').select('*').eq('company_id', cid).eq('day', day)).data || [];
    return { grid: d.filter((r) => r.src === 'grid').map((r) => ({ person: r.person, dept: r.dept, reg_hours: +r.v1, ot_hours: +r.v2 })), sales: d.filter((r) => r.src === 'sales').map((r) => ({ kind: r.kind, dept: r.dept, store: r.store, sales: +r.v1 })), counts: d.filter((r) => r.src === 'counts').map((r) => ({ kind: r.kind, dept: r.dept, value: +r.v1 })) };
  };
  const wd = +(st.workdays || 6), days = wk.dayIndex + 1, now = await snap(wk.end);
  const W = emailRows(st, now.grid, now.sales, now.counts, ppl, Math.min(1, days / wd));
  // Yesterday = this morning's week-so-far minus the morning before (first day of the week: the week so far is yesterday).
  let Y = W;
  if (wk.dayIndex > 0) {
    const prev = await snap(addDays(wk.end, -1));
    if (prev.grid.length || prev.sales.length) {
      const key = (r) => r.person + '|' + r.dept, pg = {}; prev.grid.forEach((r) => { pg[key(r)] = r; });
      const dg = now.grid.map((r) => { const p = pg[key(r)] || { reg_hours: 0, ot_hours: 0 }; return { ...r, reg_hours: r.reg_hours - p.reg_hours, ot_hours: r.ot_hours - p.ot_hours }; });
      const sk = (r) => r.kind + '|' + r.dept + '|' + r.store, ps = {}; prev.sales.forEach((r) => { ps[sk(r)] = (ps[sk(r)] || 0) + r.sales; });
      const ds = now.sales.map((r) => ({ ...r, sales: r.sales - (ps[sk(r)] || 0) }));
      const ck = (r) => r.kind + '|' + r.dept, pc = {}; prev.counts.forEach((r) => { pc[ck(r)] = (pc[ck(r)] || 0) + r.value; });
      const dc = now.counts.map((r) => ({ ...r, value: r.value - (pc[ck(r)] || 0) }));
      Y = emailRows(st, dg, ds, dc, ppl, 1 / wd);
    } else Y = null;
  }
  const body = (Y ? `<h3 style="margin:14px 0 6px">Yesterday, ${wk.end}</h3>` + emailTable(Y) : '') + `<h3 style="margin:14px 0 6px">Week so far, ${wk.start} to ${wk.end}</h3>` + emailTable(W);
  return sendMail(to, `${co.name}: Pulse Check for ${wk.end}`, wrap(`${co.name}: Pulse Check`, 'Unofficial until time cards are approved.', body));
}
// Tell the owner when a scheduled pull fails, so nobody finds out from a blank dashboard.
async function alertOwner(admin, cid, what, detail) {
  try {
    const { data: co } = await admin.from('companies').select('name,settings').eq('id', cid).single();
    const st = (co || {}).settings || {}, ae = st.alertEmail || {}, to = ae.on === true ? (ae.to || []) : [];
    return await sendMail(to.slice(0, 3), `${co.name}: ${what} did not finish`, wrap(`${what} did not finish`, 'CleanPulse will try again at the next scheduled time. You can also press Pull now on Connect your POS.', `<p>${String(detail).replace(/</g, '&lt;')}</p>`));
  } catch (_) { return 'alert failed'; }
}


// ---- Wesvic PieceCounter (presser pieces and station hours). Wesvic asks for at most one call every five minutes. ----
const WV_BASE = 'https://www.piececounter.com/DashboardWebApi2/Api/';
const WV_GAP = 5 * 60 * 1000 + 5000;
async function wvCall(admin, cid, path) {
  const { data: raw } = await admin.rpc('get_wesvic_login', { c: cid });
  if (!raw) throw new Error('Save the Wesvic login on Connect your POS first.');
  const k = JSON.parse(raw);
  await admin.from('wesvic_state').update({ last_call_at: new Date().toISOString() }).eq('company_id', cid);
  const lr = await fetch(WV_BASE + 'Auth/Login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Username: k.u, Password: k.p, CustomerCode: k.c }) });
  const sc = typeof lr.headers.getSetCookie === 'function' ? lr.headers.getSetCookie() : [lr.headers.get('set-cookie') || ''];
  const cookie = sc.filter(Boolean).map((c) => String(c).split(';')[0]).join('; ');
  if (!cookie) throw new Error('Wesvic sign-in failed (status ' + lr.status + '). Check the username, password and customer code.');
  const r = await fetch(WV_BASE + path, { headers: { Cookie: cookie, Accept: 'application/json' } });
  if (r.status !== 200) throw new Error('Wesvic returned status ' + r.status + '.');
  const d = await r.json();
  if (!Array.isArray(d)) throw new Error('Wesvic sent something unexpected.');
  return d;
}
async function wesvicQueue(admin, cid) {
  const { data: st } = await admin.from('wesvic_state').select('*').eq('company_id', cid).maybeSingle();
  const stale = !st || !st.employees_at || Date.now() - Date.parse(st.employees_at) > 7 * 864e5;
  const last = st && st.last_call_at ? Date.parse(st.last_call_at) : 0;
  const next = new Date(Math.max(Date.now(), last + WV_GAP)).toISOString();
  await admin.from('wesvic_state').upsert({ company_id: cid, step: stale ? 'employees' : 'history', next_at: next });
  return { queued: true, next_at: next, steps: stale ? 2 : 1 };
}
async function wesvicRun(admin) {
  const now = new Date().toISOString();
  const { data: rows } = await admin.from('wesvic_state').select('*').neq('step', 'idle').or(`next_at.is.null,next_at.lte.${now}`);
  let done = 0;
  for (const st of rows || []) {
    const cid = st.company_id;
    if (st.last_call_at && Date.now() - Date.parse(st.last_call_at) < WV_GAP) { await admin.from('wesvic_state').update({ next_at: new Date(Date.parse(st.last_call_at) + WV_GAP).toISOString() }).eq('company_id', cid); continue; }
    const status = (s, d) => admin.from('wesvic_connections').update({ last_pull_at: new Date().toISOString(), last_status: s, last_detail: d }).eq('company_id', cid);
    try {
      if (st.step === 'employees') {
        const list = await wvCall(admin, cid, 'Employees/Get');
        const m = {}; list.forEach((e) => { const id = e.employeeId ?? e.id; const nm = e.employeeName || e.name || [e.lastName, e.firstName].filter(Boolean).join(', '); if (id != null && nm) m[id] = nm; });
        await admin.from('wesvic_state').update({ employees: m, employees_at: new Date().toISOString(), step: 'history', next_at: new Date(Date.now() + WV_GAP).toISOString() }).eq('company_id', cid);
        done++; continue;
      }
      const { data: co } = await admin.from('companies').select('time_zone,week_starts_on').eq('id', cid).single();
      const tz = co.time_zone || 'America/Chicago', wso = co.week_starts_on ?? 1, w = weekSoFar(tz, wso);
      const days = Math.min(30, w.dayIndex + 8);
      const hist = await wvCall(admin, cid, `WorkSessionHistory/Get?AsOfDate=${w.end}&days=${days}`);
      const { data: ppl } = await admin.from('people').select('name,employee_code,last_first').eq('company_id', cid);
      const L = { people: Object.fromEntries((ppl || []).map((p) => [p.name, { code: p.employee_code, lastFirst: p.last_first }])) };
      const names = st.employees || {}, agg = {};
      for (const r of hist) {
        const day = String(r.startDateTime || '').slice(0, 10); if (!day) continue;
        const raw = names[r.employeeId] || ('Wesvic #' + r.employeeId), np = nameParts(raw);
        const person = matchPerson({ fullName: np.fullName, lastFirst: np.lastFirst }, L);
        const idx = (new Date(day + 'T12:00:00Z').getUTCDay() - wso + 7) % 7, ws = addDays(day, -idx);
        const key = person + '|' + day, a = agg[key] = agg[key] || { person, day, week_start: ws, pieces: 0, hours: 0 };
        a.pieces += Number(r.pieces) || 0; a.hours += Number(r.hours) || 0;
      }
      const rowsOut = Object.values(agg).filter((a) => a.pieces || a.hours);
      const weeks = [...new Set(rowsOut.map((a) => a.week_start))];
      for (const ws of weeks) await admin.from('weekly_person_pieces').delete().eq('company_id', cid).eq('week_start', ws).eq('source', 'wesvic');
      for (let i = 0; i < rowsOut.length; i += 500) {
        const ins = await admin.from('weekly_person_pieces').insert(rowsOut.slice(i, i + 500).map((a) => ({ company_id: cid, week_start: a.week_start, day: a.day, person: a.person, pieces: round2(a.pieces), hours: round2(a.hours), source: 'wesvic' })));
        if (ins.error) throw new Error(ins.error.message);
      }
      await admin.from('wesvic_state').update({ step: 'idle', next_at: null }).eq('company_id', cid);
      await status('ok', `${rowsOut.length} presser-days through ${w.end}`);
      await admin.from('pull_log').insert({ company_id: cid, week_start: w.start, kind: 'wesvic', status: 'ok', detail: `${rowsOut.length} presser-days` });
      done++;
    } catch (err) {
      const msg = String((err && err.message) || err);
      await admin.from('wesvic_state').update({ step: 'idle', next_at: null }).eq('company_id', cid);
      await status('error', msg);
      await admin.from('pull_log').insert({ company_id: cid, week_start: null, kind: 'wesvic', status: 'error', detail: msg });
    }
  }
  return { done };
}

// Hourly job. Nightly pulls (pull_schedule 'daily'): at local midnight, the week so far.
// Both 'daily' and 'weekly': on the time-card approval day and hour, the finished week, marked Official, then the weekly email.
async function nightly(admin) {
  const { data: cos } = await admin.from('companies').select('id,time_zone,week_starts_on,pull_schedule,settings');
  let ran = 0, failed = 0;
  for (const c of cos || []) {
    const tz = c.time_zone || 'America/Chicago', now = localNow(tz), ap = ((c.settings || {}).approval) || { day: 2, hour: 13 };
    const dow = new Date(now.ymd + 'T12:00:00Z').getUTCDay();
    const jobs = [];
    if (c.pull_schedule === 'daily' && now.hour === 0) jobs.push({ pulse: true, nightly: true });
    if (c.pull_schedule === 'daily' && now.hour === 6) jobs.push({ pulse: true, nightly: true, recheck: true }); // late clock-outs and edits get picked up
    if (now.hour === 0) { const { data: wc } = await admin.from('wesvic_connections').select('enabled').eq('company_id', c.id).maybeSingle(); if (wc && wc.enabled) await wesvicQueue(admin, c.id).catch(() => {}); }
    if (c.pull_schedule !== 'manual' && dow === +ap.day && now.hour === +ap.hour) jobs.push({ official: true, nightly: true });
    for (const o of jobs) {
      try {
        const r = await pullCompany(admin, c.id, null, o); ran++;
        if (r.errors.length) { failed++; await alertOwner(admin, c.id, o.official ? 'The official weekly pull' : 'The nightly Pulse Check pull', r.errors.join(' ')); }
        if (o.recheck && r.done.length) { const m = await dailyEmail(admin, c.id, r.week).catch((e) => 'email failed: ' + e.message); await admin.from('pull_log').insert({ company_id: c.id, week_start: r.week.start, kind: 'email', status: m === 'sent' ? 'ok' : 'skipped', detail: 'daily: ' + m }); }
        if (o.official && r.done.length) { const m = await weeklyEmail(admin, c.id, r.week).catch((e) => 'email failed: ' + e.message); await admin.from('pull_log').insert({ company_id: c.id, week_start: r.week.start, kind: 'email', status: m === 'sent' ? 'ok' : 'skipped', detail: m }); }
      } catch (err) { failed++; const msg = String((err && err.message) || err); await admin.from('pull_log').insert({ company_id: c.id, week_start: null, kind: 'nightly', status: 'error', detail: msg }); await alertOwner(admin, c.id, 'A scheduled pull', msg); }
    }
  }
  return { ran, failed };
}

const DATE_LOCK_MSG = 'Your time punches report only returns its own fixed dates (for example "last week"), so older weeks can\'t be pulled. In your POS, edit that report and change its date filter to the Date field (or remove it), then pull again. Hours already saved were kept.';

// Setup check: does the time punches report follow the dates we ask for? Asks for one older week, 5 rows at most.
async function punchesFollowDates(conn, reportId, tz, weekStartsOn) {
  const wk = lastPayWeek(new Date(Date.now() - 28 * 864e5), weekStartsOn);
  const q = 'query ($id: String!, $limit: Int, $s: DateTime, $e: DateTime) { business { getReport(id: $id, limit: $limit, startDate: $s, endDate: $e) { columns { name index } values } } }';
  const r = await posRequest(conn, q, { id: reportId, limit: 5, s: isoInZone(wk.start, '00:00:00', tz), e: isoInZone(wk.end, '23:59:59', tz) });
  try {
    const rep = JSON.parse(r.body).data.business.getReport;
    const rows = rep.values || [];
    if (!rows.length) return true; // nothing worked that week: can't tell, don't warn
    return punchesFlexible({ columns: rep.columns, rows }, wk.start, wk.end).length > 0;
  } catch (_) { return true; }
}

// After a history pull: people who worked those weeks but have no pay rate or salary.
async function missingRates(admin, cid, from, to) {
  let g = [];
  for (let i = 0; ; i += 1000) { const { data } = await admin.from('weekly_grid').select('person').eq('company_id', cid).gte('week_start', from).lte('week_start', to).range(i, i + 999); g = g.concat(data || []); if (!data || data.length < 1000) break; }
  const { data: ppl } = await admin.from('people').select('name,rate,weekly_salary,pay_type').eq('company_id', cid);
  const ok = new Set((ppl || []).filter((p) => Number(p.rate) > 0 || Number(p.weekly_salary) > 0).map((p) => p.name.toLowerCase()));
  return [...new Set(g.map((r) => r.person))].filter((n) => n && !ok.has(n.toLowerCase())).sort();
}

// Older weeks, oldest first, as many as fit in about 100 seconds. The caller calls again with "next" until done.
async function backfill(admin, cid, from, to, start) {
  const ok = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x || '');
  if (!ok(from) || !ok(to) || from > to) return { error: 'Pick a start and end week.' };
  const t0 = Date.now(), done = [], errors = [];
  let w = from;
  while (w <= to && Date.now() - t0 < 100000) {
    try { const r = await pullCompany(admin, cid, w, { nightly: true, official: true }); done.push(w); if (r.errors.length) errors.push(w + ': ' + r.errors.join('; ')); }
    catch (err) { errors.push(w + ': ' + String((err && err.message) || err)); }
    w = addDays(w, 7);
  }
  const next = w <= to ? w : null;
  const out = { done, errors, next };
  if (!next) { out.missingRates = await missingRates(admin, cid, start || from, to); if (out.missingRates.length) await admin.from('pull_log').insert({ company_id: cid, week_start: null, kind: 'people', status: 'warn', detail: 'No pay rate: ' + out.missingRates.join(', ') }); }
  return out;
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
      if (body.job === 'wesvic') return reply(await wesvicRun(admin));
      // Server-only, read-only: every saved report's title and settings (one POS call).
      if (body.job === 'reports' && body.company_id) return reply(await listReports(await connect(admin, body.company_id)));
      // Server-started history pull (same as the owner's Pull older weeks button).
      if (body.job === 'backfill' && body.company_id) return reply(await backfill(admin, body.company_id, body.from, body.to, body.start));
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
    if (body.action === 'wesvic') return reply(await wesvicQueue(admin, cid));
    if (body.action === 'backfill') return reply(await backfill(admin, cid, body.from, body.to, body.start));
    if (body.week_start && !/^\d{4}-\d{2}-\d{2}$/.test(body.week_start)) return reply({ error: 'Bad week.' }, 400);
    return reply(await pullCompany(admin, cid, body.week_start));
  } catch (err) {
    return reply({ error: String((err && err.message) || err) }, 500);
  }
});
