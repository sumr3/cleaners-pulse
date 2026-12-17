// Run: node tests/reports.test.mjs  (sample data only)
import assert from 'node:assert/strict';
import { punchStart, punchesFromReport, salesRows, salesByDept, countsByDept, reconcileHours } from '../lib/reports.js';
import { splitOvertime } from '../lib/labor.js';

assert.equal(punchStart('12/07/26 - Mon', '4:56:54 AM'), '2026-12-07T04:56:54');
assert.equal(punchStart('12/07/2026', '1:05 PM'), '2026-12-07T13:05:00');
assert.equal(punchStart('12/07/26', '12:30:00 AM'), '2026-12-07T00:30:00');

const punchesRep = {
  columns: ['Employee (Long)', 'Employee Code', 'Task', 'Paid', 'Duration (Hours)', 'Employee (Last Name First)', 'Date', 'Start Time'].map((name) => ({ name })),
  rows: [
    ['Jane Doe', 'jd01', 'Pressing', 'true', 10 * 3600, 'Doe, Jane', '12/07/26 - Mon', '6:00 AM'],
    ['Jane Doe', 'jd01', 'Pressing', 'true', 32 * 3600, 'Doe, Jane', '12/08/26 - Tue', '6:00 AM'],
    ['Jane Doe', 'jd01', 'Break', 'false', 1800, 'Doe, Jane', '12/08/26 - Tue', '11:00 AM'],
    ['Jane Doe', 'jd01', 'Pressing', 'true', 3600, 'Doe, Jane', '12/14/26 - Mon', '6:00 AM'] // next week
  ]
};
const punches = punchesFromReport(punchesRep, '2026-12-07', '2026-12-13');
assert.equal(punches.length, 2, 'unpaid and out-of-week punches dropped');
const grid = splitOvertime(punches, { taskToDept: { pressing: 'Dry Press' }, people: {} });
assert.deepEqual([grid[0].reg, grid[0].ot], [40, 2]);
assert.throws(() => punchesFromReport({ columns: [{ name: 'Task' }], rows: [] }, 'a', 'b'), /duration \(hours\)/);

const s1 = salesRows({ columns: [{ name: 'Dept' }, { name: 'Main St' }, { name: 'Missing' }, { name: 'Total', index: 'total_column' }], rows: [['Dry Press', 100000, 25000, 125000]] });
const s2 = salesRows({ columns: [{ name: 'Associated Store' }, { name: 'Dry Press' }, { name: 'Total', index: 'total_column' }], rows: [['Main St', 100000, 100000], ['', 25000, 25000]] });
assert.deepEqual(salesByDept(s1), { 'Dry Press': 1250 });
assert.deepEqual(s2.map((r) => r.store), ['Main St', 'Routes'], 'stores-as-rows works too');
assert.deepEqual(countsByDept({ rows: [['Laundry', 400], ['Dry Press', 900], ['Laundry', 10]] }), { Laundry: 410, 'Dry Press': 900 });

const rec = reconcileHours({ 'Jane D': 42, 'Ben T': 30 }, { 'Jane D': 42.05, 'Ben T': 28, 'Ann K': 5 });
assert.deepEqual(rec.rows.map((r) => r.status), ['No task hours', 'Check', 'Matches']);
assert.equal(rec.allMatch, false);
console.log('All report tests passed.');
