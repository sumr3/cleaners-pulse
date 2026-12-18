/**
 * CleanPulse — point-of-sale (POS) connection, READ-ONLY, over the POS's GraphQL API. No company data in this file.
 * Each owner supplies: apiUrl (their POS GraphQL address), apiKey, timeZone, and their report IDs.
 * The key is used only on the server; it never reaches the browser.
 */

const REPORT_QUERY =
  'query ($id: String!, $limit: Int, $page: Int, $s: DateTime, $e: DateTime) { business { getReport(id: $id, limit: $limit, page: $page, startDate: $s, endDate: $e) { title totalCount columns { name index } values } } }';

/** Sends one GraphQL request. Refuses anything that could change data in the POS. */
export async function posRequest(conn, query, variables, fetchImpl = fetch) {
  if (/\bmutation\b/i.test(query)) throw new Error('Blocked: CleanPulse only reads from your POS.');
  const res = await fetchImpl(conn.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + conn.apiKey },
    body: JSON.stringify({ query, variables: variables || {} })
  });
  const body = await res.text();
  return { status: res.status, body };
}

/** Pulls every page of one saved POS report for a date range. Returns { columns, rows }. */
export async function fetchReport(conn, reportId, startIso, endIso, fetchImpl = fetch) {
  const limit = 500;
  let page = 1, rows = [], columns = [];
  for (;;) {
    const r = await posRequest(conn, REPORT_QUERY, { id: reportId, limit, page, s: startIso, e: endIso }, fetchImpl);
    if (r.status !== 200) throw new Error('Your POS returned status ' + r.status + ' for report ' + reportId);
    const parsed = JSON.parse(r.body);
    if (parsed.errors) throw new Error('POS error for report ' + reportId + ': ' + parsed.errors[0].message);
    const rep = parsed.data.business.getReport;
    columns = rep.columns || columns;
    const batch = Array.isArray(rep.values) ? rep.values : [];
    rows = rows.concat(batch);
    if (batch.length < limit || rows.length >= rep.totalCount) break;
    page += 1;
  }
  return { columns, rows };
}

/** Column position by index or name (case-insensitive), or -1. */
export function findColumn(columns, keys) {
  for (let c = 0; c < columns.length; c++) {
    const idx = String(columns[c].index || '').toLowerCase();
    const name = String(columns[c].name || '').toLowerCase();
    if (keys.some((k) => idx === k || name === k)) return c;
  }
  return -1;
}

/** Grid report (row label, category columns, Total) -> one row per non-empty cell. Skips Total. */
export function unpivot(report, makeRow) {
  const out = [];
  for (const r of report.rows) {
    for (let c = 1; c < report.columns.length; c++) {
      if (report.columns[c].index === 'total_column') continue;
      const v = r[c];
      if (v === null || v === undefined || v === '' || Number(v) === 0) continue;
      out.push(makeRow(r[0], report.columns[c].name, v));
    }
  }
  return out;
}

export const secondsToHours = (v) => (Number(v) ? round2(Number(v) / 3600) : 0);
export const centsToDollars = (v) => (Number(v) ? round2(Number(v) / 100) : 0);
export const round2 = (n) => Math.round(n * 100) / 100;

/** "2026-12-07" + "00:00:00" -> ISO with the owner's time-zone offset on that date. */
export function isoInZone(ymd, hms, timeZone) {
  const noon = new Date(ymd + 'T12:00:00Z');
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(noon);
  const off = (parts.find((p) => p.type === 'timeZoneName')?.value || 'GMT').replace('GMT', '') || '+00:00';
  return ymd + 'T' + hms + off;
}

/** Last completed pay week. weekStartsOn: 1 = Monday (default) ... 0 = Sunday. */
export function lastPayWeek(today, weekStartsOn = 1) {
  const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const back = (d.getUTCDay() - weekStartsOn + 7) % 7;
  const start = new Date(d.getTime() - (back + 7) * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  const ymd = (x) => x.toISOString().slice(0, 10);
  return { start: ymd(start), end: ymd(end) };
}

/**
 * Employee list from the owner's "Employee List" report: rows "Last, First", one column per employee code.
 * Returns [{ fullName, code, total, keys }] where keys include the POS short name ("Jane D").
 */
export function employeeList(report) {
  const totalCol = report.columns.findIndex((c) => c.index === 'total_column');
  return report.rows.map((r) => {
    let code = '', best = 0;
    for (let c = 1; c < report.columns.length; c++) {
      const col = report.columns[c];
      if (col.index === 'total_column' || col.name === 'Missing') continue;
      const v = Number(r[c]) || 0;
      if (v > best) { best = v; code = col.name; }
    }
    const fullName = String(r[0] || '').trim();
    const [last = '', first = ''] = fullName.split(',').map((s) => s.trim());
    const keys = [fullName.toLowerCase()];
    if (first && last) {
      keys.push((first + ' ' + last.charAt(0)).toLowerCase(), (first.split(/\s+/)[0] + ' ' + last.charAt(0)).toLowerCase());
    } else if (last) keys.push(last.toLowerCase());
    return { fullName, code, total: totalCol >= 0 ? secondsToHours(r[totalCol]) : 0, keys };
  });
}

/** Matches a short name to one person; uses weekly total hours to break ties. Returns null if unsure. */
export function matchShortName(people, shortName, total, tempCode = 'temp') {
  const key = String(shortName || '').trim().toLowerCase();
  const hits = people.filter((p) => p.keys.includes(key));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    const exact = hits.filter((p) => Math.abs(p.total - total) < 0.02);
    if (exact.length === 1) return exact[0];
    const codes = hits.map((p) => p.code);
    if (codes.every((c) => c && c === codes[0]) && codes[0].toLowerCase() !== tempCode) {
      return hits.reduce((a, b) => (b.total > a.total ? b : a));
    }
    return null;
  }
  const first = key.split(/\s+/)[0];
  const byHours = people.filter((p) => Math.abs(p.total - total) < 0.02 && p.fullName.toLowerCase().includes(first));
  return byHours.length === 1 ? byHours[0] : null;
}

/** Pay rate in effect for a week from a rate history [{ eff: 'yyyy-mm-dd', rate, type }]. */
export function rateInEffect(history, weekYmd) {
  if (!history || !history.length) return null;
  const sorted = [...history].sort((a, b) => (a.eff < b.eff ? -1 : 1));
  let pick = null;
  for (const h of sorted) if (h.eff <= weekYmd) pick = h;
  return pick || sorted[0];
}

/**
 * Test connection: checks the key works and returns the business's POS address and store names,
 * so Setup can fill in the owner's stores for them.
 */
export async function testConnection(conn, fetchImpl = fetch) {
  const r = await posRequest(conn, 'query { business { subdomain stores { name } } }', {}, fetchImpl);
  if (r.status === 401 || r.status === 403) return { ok: false, error: 'Your POS did not accept this API key.' };
  if (r.status !== 200) return { ok: false, error: 'Your POS returned status ' + r.status + '.' };
  const p = JSON.parse(r.body);
  if (p.errors) return { ok: false, error: p.errors[0].message };
  const b = p.data.business;
  return { ok: true, subdomain: b.subdomain, stores: (b.stores || []).map((s) => s.name) };
}

/** Checks one pasted report code: returns its POS title so the owner can confirm it is the right report. */
export async function checkReport(conn, reportId, fetchImpl = fetch) {
  const q = 'query ($id: String!, $limit: Int) { business { getReport(id: $id, limit: $limit) { id title totalCount } } }';
  const r = await posRequest(conn, q, { id: reportId, limit: 1 }, fetchImpl);
  try {
    const p = JSON.parse(r.body);
    if (p.errors) return { ok: false, error: p.errors[0].message };
    const rep = p.data && p.data.business && p.data.business.getReport;
    return rep ? { ok: true, title: rep.title } : { ok: false, error: 'No report found for that code.' };
  } catch (e) { return { ok: false, error: 'Could not read the POS response (status ' + r.status + ').' }; }
}


/** Every saved report (KPI) in the POS, by title. Read-only. */
export async function listReports(conn, fetchImpl = fetch) {
  const r = await posRequest(conn, 'query { business { customReports { id title config } } }', {}, fetchImpl);
  if (r.status !== 200) return { ok: false, error: 'Your POS returned status ' + r.status + ' when listing reports.', reports: [] };
  try {
    const p = JSON.parse(r.body);
    if (p.errors) return { ok: false, error: p.errors[0].message, reports: [] };
    return { ok: true, reports: ((p.data && p.data.business && p.data.business.customReports) || []).map((x) => ({ id: x.id, title: String(x.title || ''), config: x.config || '' })) };
  } catch (e) { return { ok: false, error: 'Could not read the list of reports.', reports: [] }; }
}

/** Which saved report fills which slot, matched by title. CleanPulse-named reports win; duplicates marked "DELETE" are skipped. */
const MATCH = {
  punches: [/time punches/i, /labor by task/i],
  hours: [/hours by labor code/i],
  pieces: [/pieces by department/i, /dept(artment)? pieces/i],
  assembled: [/assembled sales/i, /pre.?tax sales/i, /sales by dept/i],
  incoming: [/incoming sales/i],
  employees: [/employee list/i, /employee codes/i],
  pounds: [/pounds/i],
  personpieces: [/pieces by employee/i]
};
export function matchReports(list) {
  const usable = list.filter((r) => r.title && !/^\s*delete\b/i.test(r.title) && !/duplicate/i.test(r.title));
  const out = {};
  for (const [key, pats] of Object.entries(MATCH)) {
    const hits = usable.filter((r) => pats.some((p) => p.test(r.title)) && !(key === 'assembled' && /incoming/i.test(r.title)) && !(key === 'pieces' && /detail|employee/i.test(r.title)));
    if (!hits.length) continue;
    hits.sort((a, b) => (/clean ?pulse/i.test(b.title) - /clean ?pulse/i.test(a.title)) || pats.findIndex((p) => p.test(a.title)) - pats.findIndex((p) => p.test(b.title)));
    out[key] = { id: hits[0].id, title: hits[0].title, count: hits.filter((h) => h.title === hits[0].title).length };
  }
  return out;
}

/** Report IDs the owner pastes on the Connect your POS page, keyed by what each report is for. */
export const REPORT_KEYS = ['hours', 'pieces', 'assembled', 'incoming', 'employees', 'pounds', 'punches', 'personpieces'];
