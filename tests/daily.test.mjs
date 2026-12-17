// Run: node tests/daily.test.mjs  (sample data only)
import assert from 'node:assert/strict';
import { snapshotDay, openWorkdays, projectWeekEnd } from '../lib/daily.js';

assert.deepEqual(snapshotDay('2026-12-17', 6), { day: '2026-12-16', weekStart: '2026-12-14', dayIndex: 2 });
assert.deepEqual(snapshotDay('2026-12-17', 0), { day: '2026-12-16', weekStart: '2026-12-14', dayIndex: 2 });
assert.deepEqual(snapshotDay('2026-12-14', 6), { day: '2026-12-13', weekStart: '2026-12-07', dayIndex: 6 }, 'Monday morning reports Sunday');
assert.deepEqual(snapshotDay('2026-12-17', 19), { day: '2026-12-17', weekStart: '2026-12-14', dayIndex: 3 });

assert.deepEqual(openWorkdays('2026-12-14', 2), { week: 5, soFar: 3, factor: 5 / 3 });
const holiday = openWorkdays('2026-11-23', 2, { closedDays: ['2026-11-26', '2026-11-27'] });
assert.deepEqual([holiday.week, holiday.soFar, holiday.factor], [3, 3, 1], 'closed days left out');

const p = projectWeekEnd({ pieces: 3000, hours: 150, wages: 2400, sales: 18000 }, { 'Jane D': 27, 'Ben T': 18 }, openWorkdays('2026-12-14', 2));
assert.equal(p.projected.pieces, 5000);
assert.equal(p.projected.hours, 250);
assert.deepEqual(p.overtimeWatch.map((x) => [x.name, x.projected, x.projectedOT]), [['Jane D', 45, 5]]);
assert.equal(p.projectedOTHours, 5);
assert.match(p.how, /5 open workdays ÷ 3/);
console.log('All daily tests passed.');
