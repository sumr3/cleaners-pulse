/**
 * CleanPulse — turning POS reports into rows the labor math uses. No company data here.
 */
import { unpivot, centsToDollars, secondsToHours, round2 } from './pos.js';

const colIdx = (report, name) => report.columns.map((c) => String(c.name || '').trim().toLowerCase()).indexOf(name);

/** "12/07/26 - Mon" + "4:56:54 AM" -> "2026-12-07T04:56:54" (used when the report has no Start Date column). */
export function punchStart(dateText, timeText) {
  const d = String(dateText || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!d) return '';
  const y = d[3].length === 2 ? '20' + d[3] : d[3];
  const t = String(timeText || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp])/);
  const h = t ? (Number(t[1]) % 12) + (/p/i.test(t[4]) ? 12 : 0) : 0;
  const pad = (n) => ('0' + n).slice(-2);
  return `${y}-${pad(d[1])}-${pad(d[2])}T${pad(h)}:${t ? t[2] : '00'}:${t && t[3] ? t[3] : '00'}`;
}

/**
 * "Time Punches" / "Labor by Task" report (one row per punch) -> punches for splitOvertime.
 * Keeps only paid punches inside the week. Missing required columns -> a clear error naming the column.
 */
export function punchesFromReport(report, startYmd, endYmd) {
  const need = (n) => { const i = colIdx(report, n); if (i < 0) throw new Error('The punches report is missing the column: ' + n); return i; };
  const opt = (n) => colIdx(report, n);
  const cTask = need('task'), cDur = need('duration (hours)');
  const cLong = opt('employee (long)'), cCode = opt('employee code'), cLF = opt('employee (last name first)'),
        cPaid = opt('paid'), cLabor = opt('labor code'), cStart = opt('start date'), cDate = opt('date'), cTime = opt('start time');
  const out = [];
  for (const r of report.rows) {
    const start = cStart >= 0 && r[cStart] ? String(r[cStart]) : punchStart(r[cDate], r[cTime]);
    const day = start.slice(0, 10);
    if (!day || day < startYmd || day > endYmd) continue;
    if (cPaid >= 0 && !['1', 'true', 'yes'].includes(String(r[cPaid]).toLowerCase())) continue;
    const hours = (Number(r[cDur]) || 0) / 3600; // the POS sends seconds
    if (hours <= 0) continue;
    out.push({
      start, hours, task: String(r[cTask] || '').trim(), laborCode: cLabor >= 0 ? String(r[cLabor] || '').trim() : '',
      employeeCode: cCode >= 0 ? String(r[cCode] || '').trim() : '', lastFirst: cLF >= 0 ? String(r[cLF] || '').trim() : '',
      fullName: cLong >= 0 ? String(r[cLong] || '').trim() : '', paid: true
    });
  }
  return out;
}

/**
 * Sales report (assembled or incoming) -> [{ dept, store, sales }]. Works with departments as rows or
 * stores as rows. A blank or "Missing" store means route sales.
 */
export function salesRows(report, routeLabel = 'Routes') {
  const storeRows = /store/i.test(String(report.columns[0] && report.columns[0].name));
  return unpivot(report, (rowKey, colName, value) => {
    const dept = storeRows ? colName : rowKey;
    let store = storeRows ? rowKey : colName;
    if (store === 'Missing' || store === '' || store == null) store = routeLabel;
    return { dept, store, sales: centsToDollars(value) };
  });
}

/** Totals sales rows by department: { [dept]: $ }. */
export const salesByDept = (rows) => rows.reduce((a, r) => ((a[r.dept] = round2((a[r.dept] || 0) + r.sales)), a), {});

/** Pieces or pounds report (dept, count) -> { [dept]: n }. */
export function countsByDept(report) {
  const o = {};
  for (const r of report.rows) o[r[0]] = (o[r[0]] || 0) + (Number(r[1]) || 0);
  return o;
}

/**
 * Confidence check for the owner: task hours vs payroll hours for the same week.
 * taskTotals { person: hours }, payrollTotals { person: hours }.
 * Returns rows with a status so the screen can say "matches" or "check this person".
 */
export function reconcileHours(taskTotals, payrollTotals, tolerance = 0.1) {
  const names = new Set([...Object.keys(taskTotals), ...Object.keys(payrollTotals)]);
  const rows = [...names].sort().map((n) => {
    const t = round2(taskTotals[n] || 0), p = round2(payrollTotals[n] || 0);
    const diff = round2(t - p);
    return { person: n, taskHours: t, payrollHours: p, diff, status: Math.abs(diff) <= tolerance ? 'Matches' : p === 0 ? 'Not in payroll' : t === 0 ? 'No task hours' : 'Check' };
  });
  const sum = (k) => round2(rows.reduce((a, r) => a + r[k], 0));
  return { rows, taskTotal: sum('taskHours'), payrollTotal: sum('payrollHours'), allMatch: rows.every((r) => r.status === 'Matches') };
}

export { secondsToHours };

/* ---- Reports built from the Connect your POS prompts (flat columns). Column names are matched loosely. ---- */
const norm = (s) => String(s || '').trim().toLowerCase();
function col(report, names, exactOnly = false) {
  const cols = report.columns.map((c) => norm(c.name));
  for (const n of names) { const i = cols.indexOf(n); if (i >= 0) return i; }
  if (exactOnly) return -1;
  for (const n of names) { const i = cols.findIndex((c) => c.includes(n) && !c.startsWith('week')); if (i >= 0) return i; }
  return -1;
}
/** A column of hours: the POS sends seconds, so anything over a week's worth of hours is treated as seconds. */
function hoursCol(report, i) {
  if (i < 0) return () => 0;
  const secs = report.rows.some((r) => Number(r[i]) > 168);
  return (r) => { const v = Number(r[i]) || 0; return secs ? v / 3600 : v; };
}
/** Money columns: the POS sends cents. */
const dollars = (v) => centsToDollars(v);
/** "Doe, Jane" -> { fullName: "Jane Doe", lastFirst: "doe, jane" }; "Jane Doe" -> { fullName }. */
export function nameParts(raw) {
  const s = String(raw || '').trim();
  if (s.includes(',')) { const [l, f] = s.split(',').map((x) => x.trim()); return { fullName: (f + ' ' + l).trim(), lastFirst: s.toLowerCase() }; }
  return { fullName: s, lastFirst: '' };
}
const ymdOf = (v) => {
  const s = String(v || '');
  const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/); if (iso) return iso[0];
  const us = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (us) { const y = us[3].length === 2 ? '20' + us[3] : us[3]; return `${y}-${('0' + us[1]).slice(-2)}-${('0' + us[2]).slice(-2)}`; }
  return '';
};

/** Is this a one-row-per-punch report (has a clock-in time) or a weekly summary? */
export function isPunchReport(report) {
  return col(report, ['clock in', 'start date', 'start time', 'time in', 'punch in', 'clock in time'], true) >= 0 || (col(report, ['duration (hours)']) >= 0 && col(report, ['task']) >= 0);
}

/** Punch report -> punches for splitPunches. Accepts a classic punches report or the CleanPulse one. */
export function punchesFlexible(report, startYmd, endYmd) {
  if (colIdx(report, 'duration (hours)') >= 0 && colIdx(report, 'task') >= 0) return punchesFromReport(report, startYmd, endYmd);
  const cEmp = col(report, ['employee name', 'employee (long)', 'employee', 'name']);
  const cCode = col(report, ['employee id', 'employee code']);
  const cTask = col(report, ['labor code', 'task']);
  const cIn = col(report, ['clock in', 'time in', 'punch in', 'start', 'start time', 'start date']);
  const cOut = col(report, ['clock out', 'time out', 'punch out', 'end']);
  const cDate = col(report, ['date']);
  const hrs = hoursCol(report, col(report, ['hours', 'total hours', 'duration']));
  if (cEmp < 0 || cTask < 0 || cIn < 0) throw new Error('The time punches report needs Employee Name, Labor Code and Clock In columns.');
  const out = [];
  for (const r of report.rows) {
    let start = String(r[cIn] || '');
    if (!/\d{4}-\d{2}-\d{2}/.test(start) && cDate >= 0) start = punchStart(r[cDate], start);
    const day = ymdOf(start);
    if (!day || day < startYmd || day > endYmd) continue;
    let hours = hrs(r);
    let end = cOut >= 0 ? String(r[cOut] || '') : '';
    if (end && !/\d{4}-\d{2}-\d{2}/.test(end) && cDate >= 0) end = punchStart(r[cDate], end);
    if (!hours && end) hours = (new Date(end) - new Date(start)) / 3600000;
    if (!(hours > 0)) continue;
    const n = nameParts(r[cEmp]);
    out.push({ start, end, hours, task: String(r[cTask] || '').trim(), laborCode: '', employeeCode: cCode >= 0 ? String(r[cCode] || '').trim() : '', lastFirst: n.lastFirst, fullName: n.fullName, paid: true });
  }
  return out;
}

/** Weekly summary report (employee, labor code, regular, overtime) -> grid rows like splitOvertime's. */
export function hoursFromSummary(report, weekYmd, toPerson, toDept) {
  const cEmp = col(report, ['employee name', 'employee', 'name']);
  const cCode = col(report, ['employee id', 'employee code']);
  const cTask = col(report, ['labor code', 'task']);
  const cWeek = col(report, ['week start date', 'week start', 'week']);
  const reg = hoursCol(report, col(report, ['regular hours', 'reg hours', 'regular']));
  const ot = hoursCol(report, col(report, ['overtime hours', 'ot hours', 'overtime']));
  const tot = hoursCol(report, col(report, ['total hours', 'hours']));
  if (cEmp < 0 || cTask < 0) throw new Error('The hours report needs Employee Name and Labor Code columns.');
  const agg = {};
  for (const r of report.rows) {
    if (cWeek >= 0 && ymdOf(r[cWeek]) && ymdOf(r[cWeek]) !== weekYmd) continue;
    const n = nameParts(r[cEmp]);
    const person = toPerson({ fullName: n.fullName, lastFirst: n.lastFirst, employeeCode: cCode >= 0 ? String(r[cCode] || '').trim() : '' });
    if (!person) continue;
    const task = String(r[cTask] || '').trim() || '(no task)';
    let rg = reg(r), o = ot(r);
    if (!rg && !o) rg = tot(r);
    if (!(rg + o > 0)) continue;
    const dept = toDept(task);
    const k = person + '|' + dept + '|' + task;
    const a = (agg[k] = agg[k] || { person, dept, task, reg: 0, ot: 0 });
    a.reg += rg; a.ot += o;
  }
  return Object.values(agg).map((a) => ({ ...a, reg: round2(a.reg), ot: round2(a.ot) }));
}

/** Sales report: flat (Store, Department, Sales) or a grid (stores x departments). -> [{ dept, store, sales }] */
export function salesFlexible(report, weekYmd, routeLabel = 'Routes') {
  const cDept = col(report, ['department', 'dept']);
  const cSales = col(report, ['assembled sales', 'incoming sales', 'sales', 'amount']);
  if (cDept < 0 || cSales < 0) return salesRows(report, routeLabel);
  const cStore = col(report, ['store', 'location']);
  const cWeek = col(report, ['week start date', 'week start', 'week']);
  const agg = {};
  for (const r of report.rows) {
    if (cWeek >= 0 && ymdOf(r[cWeek]) && ymdOf(r[cWeek]) !== weekYmd) continue;
    let store = cStore >= 0 ? String(r[cStore] || '').trim() : 'All stores';
    if (!store || store === 'Missing') store = routeLabel;
    const dept = String(r[cDept] || '').trim() || 'Unmapped';
    const k = dept + '|' + store;
    agg[k] = (agg[k] || 0) + dollars(r[cSales]);
  }
  return Object.entries(agg).map(([k, v]) => { const [dept, store] = k.split('|'); return { dept, store, sales: round2(v) }; });
}

/** Pieces or pounds report: flat (Department, Pieces) or the classic two-column one. -> { [dept]: n } */
export function countsFlexible(report, weekYmd) {
  const cDept = col(report, ['department', 'dept']);
  const cVal = col(report, ['pieces', 'pounds', 'count', 'weight']);
  if (cDept < 0 || cVal < 0) return countsByDept(report);
  const cWeek = col(report, ['week start date', 'week start', 'week']);
  const o = {};
  for (const r of report.rows) {
    if (cWeek >= 0 && ymdOf(r[cWeek]) && ymdOf(r[cWeek]) !== weekYmd) continue;
    const d = String(r[cDept] || '').trim() || 'Unmapped';
    o[d] = round2((o[d] || 0) + (Number(r[cVal]) || 0));
  }
  return o;
}

/** Pieces by person (who finished them): Employee + Pieces, optional week column. -> [{ name, pieces }] (raw names). */
export function personPiecesFlexible(report, weekYmd) {
  const cEmp = col(report, ['employee name', 'employee', 'team member', 'name']);
  const cVal = col(report, ['pieces', 'count', 'piece count']);
  if (cEmp < 0 || cVal < 0) return [];
  const cWeek = col(report, ['week start date', 'week start', 'week']);
  const o = {};
  for (const r of report.rows) {
    if (cWeek >= 0 && ymdOf(r[cWeek]) && ymdOf(r[cWeek]) !== weekYmd) continue;
    const n = String(r[cEmp] || '').trim(); if (!n) continue;
    o[n] = round2((o[n] || 0) + (Number(r[cVal]) || 0));
  }
  return Object.entries(o).map(([name, pieces]) => ({ name, pieces }));
}
