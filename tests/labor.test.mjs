// Run: node tests/labor.test.mjs  (sample data only)
import assert from 'node:assert/strict';
import { splitOvertime, weeklyLabor, laborPct, plantPPLH, projectWeek } from '../lib/labor.js';

const settings = {
  otThreshold: 40, otMultiplier: 1.5,
  taskToDept: { pressing: 'Dry Press', washer: 'Laundry', counter: 'Counter', 'sister co': 'Sister Company' },
  people: {
    'Ana R': { code: 'a1', type: 'Hourly', rate: 15 },
    'Ben T': { code: 'b2', type: 'Hourly', rate: 12 },
    'Cam S': { code: 'c3', type: 'Salary', weeklySalary: 1000, salaryDept: 'Dry Press', ignoreClockIns: true, excludeFromPPLH: true },
    'Temp K': { lastFirst: 'k, temp', type: 'Temp' }
  },
  tempRate: { reg: 18, ot: 27 },
  salesBase: { 'Dry Press': 'assembled', Laundry: 'assembled', Counter: 'incoming' },
  productionDepts: ['Laundry', 'Dry Press'],
  excludeDepts: ['Sister Company']
};

// Ana: 38 hrs pressing, then 4 hrs washer -> 2 reg + 2 OT on washer
const day = (d, h) => `2026-12-0${d}T0${h}:00:00`;
const punches = [
  { start: day(7, 6), hours: 10, task: 'pressing', employeeCode: 'a1' },
  { start: day(8, 6), hours: 10, task: 'pressing', employeeCode: 'a1' },
  { start: day(9, 6), hours: 10, task: 'pressing', employeeCode: 'a1' },
  { start: day(10, 6), hours: 8, task: 'pressing', employeeCode: 'a1' },
  { start: day(11, 6), hours: 4, task: 'washer', employeeCode: 'a1' },
  { start: day(7, 7), hours: 20, task: 'counter', employeeCode: 'b2' },
  { start: day(8, 7), hours: 5, task: 'sister co', employeeCode: 'b2' },
  { start: day(7, 8), hours: 9, task: 'pressing', employeeCode: 'c3' },          // ignored clock-in
  { start: day(7, 9), hours: 10, task: 'washer', employeeCode: 'temp', lastFirst: 'k, temp' }
];

const grid = splitOvertime(punches, settings);
const find = (p, t) => grid.find((r) => r.person === p && r.task === t);
assert.deepEqual([find('Ana R', 'pressing').reg, find('Ana R', 'pressing').ot], [38, 0]);
assert.deepEqual([find('Ana R', 'washer').reg, find('Ana R', 'washer').ot], [2, 2]);
assert.equal(grid.some((r) => r.person === 'Cam S'), false, 'ignored clock-ins');
assert.equal(find('Temp K', 'washer').reg, 10, 'temp matched by name');

const labor = weeklyLabor(grid, settings, [{ person: 'Ben T', dept: 'Counter', amount: 50, kind: 'PTO' }]);
assert.equal(labor['Dry Press'].wages, 38 * 15 + 1000, 'hourly + weekly salary');
assert.equal(labor['Laundry'].wages, 2 * 15 + 2 * 22.5 + 10 * 18, 'OT at 1.5x, temp rate');
assert.equal(labor['Counter'].wages, 20 * 12 + 50, 'PTO counts as labor $');
assert.equal(labor['Counter'].hours, 20, 'PTO is not hours worked');
assert.equal(labor['Sister Company'], undefined, 'excluded dept');

const sales = { assembled: { 'Dry Press': 10000, Laundry: 5000 }, incoming: { Counter: 4000 } };
assert.equal(laborPct('Counter', labor.Counter.wages, sales, settings), 290 / 4000, 'counter uses incoming');
assert.equal(laborPct('Laundry', 1, {}, settings), null, 'missing sales -> null, never 0');

assert.equal(plantPPLH(grid, { 'Dry Press': 1000, Laundry: 400 }, settings), 1400 / (38 + 4 + 10));
assert.equal(projectWeek(300, 3), 500);
console.log('All labor tests passed (' + grid.length + ' grid rows).');

// Task wins over the employee's POS department (a sister-company punch landed in Counter because the person's POS department was CSR)
{
  const { deptOf } = await import('../lib/labor.js');
  const s = { taskToDept: { CSR: 'Counter (CSR)', 'Sister Production': 'Sister Production' } };
  const assert = (await import('node:assert')).default;
  assert.equal(deptOf('Sister Production', 'CSR', s), 'Sister Production');
  assert.equal(deptOf('Something new', 'CSR', s), 'Counter (CSR)');
  assert.equal(deptOf('Something new', '', s), 'Unmapped');
  console.log('ok deptOf task first');
}
