// Run: node tests/smrt.test.mjs  (fake SMRT responses only)
import assert from 'node:assert/strict';
import { testConnection, checkReport, fetchReport, smrtRequest, unpivot, employeeList, matchShortName, rateInEffect, isoInZone, lastPayWeek, centsToDollars } from '../lib/smrt.js';

const conn = { apiUrl: 'https://example.invalid/graphql', apiKey: 'test-key' };

// Paging: 501 rows across 2 pages
let calls = 0;
const fakeFetch = async (url, opts) => {
  calls++;
  const { variables } = JSON.parse(opts.body);
  assert.equal(opts.headers.Authorization, 'Bearer test-key');
  const n = variables.page === 1 ? 500 : 1;
  const values = Array.from({ length: n }, (_, i) => ['Row ' + i, 3600]);
  return { status: 200, text: async () => JSON.stringify({ data: { business: { getReport: { totalCount: 501, columns: [{ name: 'Employee' }, { name: 'Hours' }], values } } } }) };
};
const rep = await fetchReport(conn, 'rep-1', '2026-12-07T00:00:00-06:00', '2026-12-13T23:59:59-06:00', fakeFetch);
assert.equal(rep.rows.length, 501); assert.equal(calls, 2);

await assert.rejects(() => smrtRequest(conn, 'mutation { x }', {}, fakeFetch), /only reads/);

const sales = { columns: [{ name: 'Dept' }, { name: 'Store A' }, { name: 'Missing' }, { name: 'Total', index: 'total_column' }], rows: [['Dry Press', 12345, 500, 12845]] };
const s = unpivot(sales, (dept, store, v) => [dept, store === 'Missing' ? 'Routes' : store, centsToDollars(v)]);
assert.deepEqual(s, [['Dry Press', 'Store A', 123.45], ['Dry Press', 'Routes', 5]]);

const emp = employeeList({ columns: [{ name: 'Name' }, { name: 'jd01' }, { name: 'temp' }, { name: 'Total', index: 'total_column' }],
  rows: [['Doe, Jane', 36000, 0, 36000], ['Roe, Jon', 0, 7200, 7200], ['Dean, Jane', 0, 18000, 18000]] });
assert.equal(matchShortName(emp, 'Jon R', 2).fullName, 'Roe, Jon');
assert.equal(matchShortName(emp, 'Jane D', 10).fullName, 'Doe, Jane', 'tie broken by hours');
assert.equal(matchShortName(emp, 'Jane D', 7), null, 'unsure -> null');

assert.equal(rateInEffect([{ eff: '2026-01-05', rate: 12 }, { eff: '2026-06-01', rate: 13 }], '2026-07-06').rate, 13);
assert.equal(rateInEffect([{ eff: '2026-06-01', rate: 13 }], '2026-01-01').rate, 13);
assert.equal(isoInZone('2026-12-07', '00:00:00', 'America/Chicago'), '2026-12-07T00:00:00-06:00');
assert.equal(isoInZone('2026-07-06', '00:00:00', 'America/Chicago'), '2026-07-06T00:00:00-05:00');
assert.deepEqual(lastPayWeek(new Date('2026-12-17T12:00:00Z')), { start: '2026-12-07', end: '2026-12-13' });
assert.deepEqual(lastPayWeek(new Date('2026-12-17T12:00:00Z'), 0), { start: '2026-12-06', end: '2026-12-12' });
const ok = async () => ({ status: 200, text: async () => JSON.stringify({ data: { business: { subdomain: 'sample', stores: [{ name: 'Main St' }, { name: 'Oak Plaza' }] } } }) });
assert.deepEqual(await testConnection(conn, ok), { ok: true, subdomain: 'sample', stores: ['Main St', 'Oak Plaza'] });
assert.equal((await testConnection(conn, async () => ({ status: 401, text: async () => '' }))).ok, false);
const rpt = async () => ({ status: 200, text: async () => JSON.stringify({ data: { business: { getReport: { id: 'x', title: 'TOOLKIT - Pieces by Department Weekly', totalCount: 9 } } } }) });
assert.equal((await checkReport(conn, 'x', rpt)).title, 'TOOLKIT - Pieces by Department Weekly');
console.log('All SMRT tests passed.');
