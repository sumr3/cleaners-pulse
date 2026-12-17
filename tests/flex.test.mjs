import assert from 'node:assert/strict';
import { punchesFlexible, hoursFromSummary, salesFlexible, countsFlexible, isPunchReport, nameParts } from '../lib/reports.js';
import { splitPunches, splitOvertime } from '../lib/labor.js';
const rep = (names, rows) => ({ columns: names.map((n) => ({ name: n, index: n })), rows });
// summary hours in seconds
const h = rep(['Week Start Date', 'Employee Name', 'Employee ID', 'Labor Code', 'Regular Hours', 'Overtime Hours', 'Total Hours'], [
  ['2026-12-07', 'Doe, Jane', 'jd', 'WASH', 36000, 0, 36000], ['2026-12-07', 'Doe, Jane', 'jd', 'PRESS', 108000, 7200, 115200], ['2026-11-30', 'Doe, Jane', 'jd', 'WASH', 3600, 0, 3600]]);
assert.equal(isPunchReport(h), false);
const g = hoursFromSummary(h, '2026-12-07', (p) => p.fullName.split(' ')[0] + ' ' + p.fullName.split(' ')[1][0], (t) => (t === 'WASH' ? 'Laundry' : 'Dry Press'));
assert.deepEqual(g.map((x) => [x.person, x.dept, x.reg, x.ot]), [['Jane D', 'Laundry', 10, 0], ['Jane D', 'Dry Press', 30, 2]]);
// punches
const p = rep(['Employee Name', 'Labor Code', 'Clock In', 'Clock Out', 'Hours'], [
  ['Jane Doe', 'WASH', '2026-12-07T07:00:00', '2026-12-07T15:00:00', 8], ['Jane Doe', 'PRESS', '2026-12-08T07:00:00', '2026-12-09T15:00:00', 34], ['Jane Doe', 'WASH', '2026-12-14T07:00:00', '', 5]]);
assert.equal(isPunchReport(p), true);
const pu = punchesFlexible(p, '2026-12-07', '2026-12-13');
assert.equal(pu.length, 2);
const settings = { taskToDept: { wash: 'Laundry', press: 'Dry Press' } };
const sp = splitPunches(pu, settings);
assert.deepEqual(sp.map((x) => [x.task, x.reg, x.ot]), [['WASH', 8, 0], ['PRESS', 32, 2]]);
assert.deepEqual(splitOvertime(pu, settings).map((x) => [x.dept, x.reg, x.ot]), [['Laundry', 8, 0], ['Dry Press', 32, 2]]);
// sales in cents, blank store -> Routes
const s = rep(['Week Start Date', 'Store', 'Department', 'Assembled Sales'], [['2026-12-07', 'Main', 'Laundry', 150000], ['2026-12-07', '', 'Laundry', 5000], ['2026-12-07', 'Main', 'Laundry', 50]]);
assert.deepEqual(salesFlexible(s, '2026-12-07'), [{ dept: 'Laundry', store: 'Main', sales: 1500.5 }, { dept: 'Laundry', store: 'Routes', sales: 50 }]);
assert.deepEqual(countsFlexible(rep(['Week Start Date', 'Store', 'Department', 'Pieces'], [['2026-12-07', 'A', 'Laundry', 10], ['2026-12-07', 'B', 'Laundry', 5]]), '2026-12-07'), { Laundry: 15 });
assert.deepEqual(nameParts('Doe, Jane'), { fullName: 'Jane Doe', lastFirst: 'doe, jane' });
console.log('flex tests ok');
