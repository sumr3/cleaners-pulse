/**
 * Cleaner's Pulse — daily snapshot and week-end projection. No company data here.
 * settings: { workdays: 5, otThreshold: 40, closedDays: ['2026-11-26', ...] (whole-business closures) }
 */
import { round2 } from './smrt.js';

const ymd = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => ymd(new Date(Date.parse(s + 'T12:00:00Z') + n * 86400000));

/**
 * Which day a snapshot reports. Runs before the cutoff hour (default 6 PM) report yesterday, the
 * full day that just ended; later runs report today. Returns { day, weekStart, dayIndex } (Monday = 0).
 */
export function snapshotDay(localYmd, localHour, cutoffHour = 18, weekStartsOn = 1) {
  const day = localHour < cutoffHour ? addDays(localYmd, -1) : localYmd;
  const dow = new Date(day + 'T12:00:00Z').getUTCDay();
  const idx = (dow - weekStartsOn + 7) % 7;
  return { day, weekStart: addDays(day, -idx), dayIndex: idx };
}

/** Open workdays in the week and through the snapshot day, leaving out whole-business closures. */
export function openWorkdays(weekStart, dayIndex, settings = {}) {
  const n = settings.workdays ?? 5;
  const closed = new Set(settings.closedDays || []);
  let week = 0, soFar = 0;
  for (let i = 0; i < n; i++) {
    if (closed.has(addDays(weekStart, i))) continue;
    week++;
    if (i <= dayIndex) soFar++;
  }
  return { week, soFar, factor: soFar === 0 || soFar >= week ? 1 : week / soFar };
}

/**
 * Week-end projection from week-to-date totals.
 * wtd: { pieces, hours, wages, sales } (production departments only). hoursByPerson: { name: wtdHours }.
 */
export function projectWeekEnd(wtd, hoursByPerson, open, settings = {}) {
  const f = open.factor, limit = settings.otThreshold ?? 40;
  const people = Object.entries(hoursByPerson || {}).map(([name, h]) => ({ name, soFar: round2(h), projected: round2(h * f) }));
  const overtime = people.filter((p) => p.projected > limit).map((p) => ({ ...p, projectedOT: round2(p.projected - limit) }));
  return {
    workdaysSoFar: open.soFar, workdaysInWeek: open.week, factor: round2(f),
    wtd: { ...wtd, pplh: wtd.hours ? round2(wtd.pieces / wtd.hours) : null, laborPct: wtd.sales ? wtd.wages / wtd.sales : null },
    projected: { pieces: round2(wtd.pieces * f), hours: round2(wtd.hours * f), wages: round2(wtd.wages * f), sales: round2(wtd.sales * f),
      pplh: wtd.hours ? round2(wtd.pieces / wtd.hours) : null, laborPct: wtd.sales ? wtd.wages / wtd.sales : null },
    projectedOTHours: round2(overtime.reduce((a, p) => a + p.projectedOT, 0)),
    overtimeWatch: overtime.sort((a, b) => b.projectedOT - a.projectedOT),
    how: `Projected = week-to-date × ${open.week} open workdays ÷ ${open.soFar} so far`
  };
}
