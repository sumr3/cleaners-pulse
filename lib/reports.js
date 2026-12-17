/**
 * Cleaner's Pulse — turning SMRT reports into rows the labor math uses. No company data here.
 */
import { unpivot, centsToDollars, secondsToHours, round2 } from './smrt.js';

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
    const hours = (Number(r[cDur]) || 0) / 3600; // SMRT sends seconds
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
