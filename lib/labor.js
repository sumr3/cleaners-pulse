/**
 * CleanPulse — labor math (no company data in this file).
 * Every company-specific value comes from the owner's settings object.
 *
 * settings = {
 *   otThreshold: 40,            // weekly hours before overtime
 *   otMultiplier: 1.5,
 *   taskToDept: { 'pressing': 'Dry Press', ... },     // POS task or labor code -> department
 *   people: {                                        // optional per-person rules
 *     'Jane D': { code: 'jd01', lastFirst: 'doe, jane', type: 'Hourly'|'Salary'|'Temp',
 *                 rate: 15, weeklySalary: 0, salaryDept: '', ignoreClockIns: false,
 *                 excludeFromPPLH: false }
 *   },
 *   tempRate: { reg: 0, ot: 0 },   // agency temps matched by name (they often share one POS code)
 *   tempCode: 'temp',
 *   salesBase: { 'Dry Press': 'assembled', 'Counter': 'incoming', ... },
 *   productionDepts: ['Laundry', 'Dry Press'],
 *   excludeDepts: []               // departments that count toward overtime but not toward this business (e.g. a sister company)
 * }
 */

/** Find who a punch belongs to: by employee code, then "last, first", then "First L". Temps match by name only. */
export function matchPerson(punch, settings) {
  const people = settings.people || {};
  const tempCode = String(settings.tempCode || 'temp').toLowerCase();
  const code = String(punch.employeeCode || '').trim().toLowerCase();
  const lf = String(punch.lastFirst || '').trim().toLowerCase();
  for (const [name, p] of Object.entries(people)) {
    if (code && code !== tempCode && String(p.code || '').toLowerCase() === code) return name;
  }
  for (const [name, p] of Object.entries(people)) {
    if (lf && String(p.lastFirst || '').toLowerCase() === lf) return name;
  }
  const parts = String(punch.fullName || '').trim().split(/\s+/);
  return parts.length > 1 ? parts[0] + ' ' + parts[parts.length - 1].charAt(0).toUpperCase() : (parts[0] || lf || 'Unknown');
}

/** Department for a task (or labor code). Unknown tasks show as "Unmapped" so the owner can fix them. */
export function deptOf(task, laborCode, settings) {
  const m = settings.taskToDept || {};
  const k = String(task || '').trim().toLowerCase();
  const l = String(laborCode || '').trim().toLowerCase();
  // The task they clocked into wins; the employee's POS department is only a fallback.
  for (const [key, dept] of Object.entries(m)) if (key.toLowerCase() === k) return dept;
  if (l) for (const [key, dept] of Object.entries(m)) if (key.toLowerCase() === l) return dept;
  return 'Unmapped';
}

/**
 * Split a week of paid punches into regular and overtime per punch.
 * Rule: once someone passes the weekly threshold, the rest of that punch and every later punch is
 * overtime, charged to the task they were clocked into.
 * punches: [{ start: ISO string, end?, hours, task, laborCode, employeeCode, lastFirst, fullName, paid: true }]
 * Returns [{ person, dept, task, start, end, hours, reg, ot }] sorted by person then time.
 */
export function splitPunches(punches, settings) {
  const limit = settings.otThreshold ?? 40;
  const people = {};
  for (const p of punches) {
    if (p.paid === false) continue;
    const hrs = Number(p.hours) || 0;
    if (hrs <= 0) continue;
    const who = matchPerson(p, settings);
    const rule = (settings.people || {})[who] || {};
    if (rule.ignoreClockIns) continue; // clocks in only to check; salary still counts
    const task = String(p.task || p.laborCode || '(no task)').trim();
    const dept = deptOf(p.task, p.laborCode, settings);
    (people[who] = people[who] || []).push({ person: who, t: new Date(p.start).getTime(), start: p.start, end: p.end || '', hours: hrs, dept, task });
  }
  const out = [];
  for (const list of Object.values(people)) {
    let run = 0;
    list.sort((a, b) => a.t - b.t).forEach((p) => {
      const reg = Math.max(0, Math.min(p.hours, limit - run));
      run += p.hours;
      const { t, ...rest } = p;
      out.push({ ...rest, hours: round2(p.hours), reg: round2(reg), ot: round2(p.hours - reg) });
    });
  }
  return out;
}

/** Same split, totalled per person, department and task (the weekly grid). */
export function splitOvertime(punches, settings) {
  const agg = {};
  for (const p of splitPunches(punches, settings)) {
    const k = p.person + '|' + p.dept + '|' + p.task;
    const a = (agg[k] = agg[k] || { person: p.person, dept: p.dept, task: p.task, reg: 0, ot: 0 });
    a.reg += p.reg; a.ot += p.ot;
  }
  return Object.values(agg).map((a) => ({ ...a, reg: round2(a.reg), ot: round2(a.ot) }));
}

/** Gross wages for a grid row (no employer taxes). Temps use the temp rate. */
export function wagesFor(row, settings) {
  const p = (settings.people || {})[row.person] || {};
  const m = settings.otMultiplier ?? 1.5;
  if (p.type === 'Salary') return 0; // salary is added once per week by weeklyLabor
  const regRate = p.type === 'Temp' ? (settings.tempRate?.reg || 0) : (Number(p.rate) || 0);
  const otRate = p.type === 'Temp' ? (settings.tempRate?.ot || regRate * m) : regRate * m;
  if (!regRate) return null; // no rate on file -> "Not connected", never $0
  return round2(row.reg * regRate + row.ot * otRate);
}

/**
 * Labor $ and hours by department for one week.
 * grid: output of splitOvertime. extras: [{ person, dept, amount, kind: 'PTO'|'Bonus' }]
 * Returns { [dept]: { hours, wages, missingRates: [names] } }
 */
export function weeklyLabor(grid, settings, extras = []) {
  const out = {};
  const D = (d) => (out[d] = out[d] || { hours: 0, wages: 0, missingRates: [] });
  const exclude = new Set(settings.excludeDepts || []);
  for (const r of grid) {
    if (exclude.has(r.dept)) continue;
    const d = D(r.dept);
    d.hours += r.reg + r.ot;
    const w = wagesFor(r, settings);
    if (w === null) { if (!d.missingRates.includes(r.person)) d.missingRates.push(r.person); } else d.wages += w;
  }
  for (const [name, p] of Object.entries(settings.people || {})) {
    if (p.type === 'Salary' && p.weeklySalary && p.salaryDept) D(p.salaryDept).wages += Number(p.weeklySalary);
  }
  for (const x of extras) if (!exclude.has(x.dept)) D(x.dept).wages += Number(x.amount) || 0; // PTO, holiday and bonus pay count as labor, not as hours worked
  for (const d of Object.values(out)) { d.hours = round2(d.hours); d.wages = round2(d.wages); }
  return out;
}

/**
 * Labor % for a department: wages ÷ the department's sales base (assembled or incoming, per settings).
 * sales = { assembled: { [dept]: $ }, incoming: { [dept]: $ } }. Returns null when sales are missing.
 */
export function laborPct(dept, wages, sales, settings) {
  const base = (settings.salesBase || {})[dept] || 'assembled';
  const s = sales?.[base]?.[dept];
  if (!s) return null;
  return wages / s;
}

/** Plant pieces per labor hour: production pieces ÷ production hours, minus people flagged excludeFromPPLH. */
export function plantPPLH(grid, piecesByDept, settings) {
  const prod = new Set(settings.productionDepts || []);
  let pieces = 0, hours = 0;
  for (const [d, n] of Object.entries(piecesByDept || {})) if (prod.has(d)) pieces += Number(n) || 0;
  for (const r of grid) {
    const p = (settings.people || {})[r.person] || {};
    if (prod.has(r.dept) && !p.excludeFromPPLH) hours += r.reg + r.ot;
  }
  return hours > 0 ? pieces / hours : null;
}

/** Projected full week from week-to-date (Mon–Fri workdays). */
export function projectWeek(value, workdaysSoFar) {
  const w = Math.max(1, Math.min(5, workdaysSoFar));
  return value * (5 / w);
}

export function round2(n) { return Math.round(n * 100) / 100; }
