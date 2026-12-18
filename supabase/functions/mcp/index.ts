// @ts-nocheck
/**
 * CleanPulse connector (MCP server) for Claude and other AI apps.
 * The app signs in as a CleanPulse user through Supabase's OAuth 2.1 server (the owner clicks Allow on
 * getcleanpulse.com/oauth/consent). Every query runs as that user, so row-level security decides what it
 * can see and change: owners can add people, pay rates, paid time off, days off and time-clock hours;
 * managers and viewers can only read what their role allows. No keys are stored or passed around here.
 * No company data in this file.
 */
import { createMcpHandler, McpServer } from 'npm:@modelcontextprotocol/server@^2.0.0';
import { pipeline } from 'npm:@supabase/middleware@1';
import { withOAuthProtectedResource, withSupabase } from 'npm:@supabase/server@1';
import { z } from 'npm:zod@^4.3.6';

const ok = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 1) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });
const ymd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const low = (s) => String(s || '').trim().toLowerCase();

async function myCompanies(supabase) {
  const { data, error } = await supabase.from('memberships').select('role,can_see_pay,departments,companies(id,name,time_zone,week_starts_on,settings)');
  if (error) throw new Error(error.message);
  return (data || []).filter((m) => m.companies);
}
async function company(supabase, id, needOwner) {
  const all = await myCompanies(supabase);
  const m = id ? all.find((x) => x.companies.id === id) : all.length === 1 ? all[0] : null;
  if (!m) throw new Error(id ? 'You are not a member of that company.' : 'You belong to more than one company. Pass company_id (use whoami to list them).');
  if (needOwner && m.role !== 'owner') throw new Error('Only the company owner can change this.');
  return m;
}
// Which department a labor code or job belongs to, from the owner's Setup (same rule as the app).
function deptOfCode(settings, code) {
  const c = low(code);
  for (const d of (settings.depts || [])) {
    if (String(d.c || '').split(',').map(low).filter(Boolean).includes(c) || low(d.n) === c) return d.n;
  }
  return 'Unmapped';
}
async function logIt(supabase, cid, week, what) {
  await supabase.from('pull_log').insert({ company_id: cid, week_start: week || null, kind: 'upload', status: 'ok', detail: 'claude|' + what }).then(() => {}, () => {});
}

function tools(server, supabase) {
  const cidArg = z.string().uuid().optional().describe('CleanPulse company id. Optional when you belong to one company.');

  server.registerTool('whoami', {
    description: 'Who is signed in to CleanPulse, and the companies they belong to with their role (owner, manager, viewer). Call this first.',
    inputSchema: z.object({}), annotations: { readOnlyHint: true }
  }, async () => {
    const { data: u } = await supabase.auth.getUser();
    const all = await myCompanies(supabase);
    return ok({ email: u && u.user ? u.user.email : null, companies: all.map((m) => ({ id: m.companies.id, name: m.companies.name, role: m.role, can_see_pay: m.role === 'owner' || m.can_see_pay })) });
  });

  server.registerTool('get_setup', {
    description: 'The company setup: departments (labor codes, POS sales departments, sales base, labor % goal, pieces per hour goal, left out or not), stores and groups, pay week start day, time zone, closed days. Use the department names exactly as listed when saving people or hours.',
    inputSchema: z.object({ company_id: cidArg }), annotations: { readOnlyHint: true }
  }, async ({ company_id }) => {
    const m = await company(supabase, company_id);
    const st = m.companies.settings || {};
    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    return ok({
      company: m.companies.name, time_zone: m.companies.time_zone, pay_week_starts: days[m.companies.week_starts_on] || 'Monday',
      departments: (st.depts || []).map((d) => ({ name: d.n, area: d.area || '', labor_codes: d.c || '', pos_sales_departments: d.sd || '', sales_base: d.b || 'Assembled', labor_pct_goal: d.g ?? null, per_hour_goal: d.pg ?? null, measured_in: d.m || '', left_out_of_totals: !!d.x })),
      stores: (st.stores || []).map((s) => ({ name: s.n, group: s.t || '', goal: s.g ?? null })),
      closed_days: st.closedDays || [], left_out_stores: st.excludeStores || [], sent_out_sales_departments: st.sentOut || []
    });
  });

  server.registerTool('list_people', {
    description: 'Everyone on People and pay: name as the POS shows it, employee code, pay type, hourly rate or weekly salary, home department, standard weekly hours, active. Pay is only included if your role can see pay.',
    inputSchema: z.object({ company_id: cidArg, active_only: z.boolean().default(false) }), annotations: { readOnlyHint: true }
  }, async ({ company_id, active_only }) => {
    const m = await company(supabase, company_id);
    let q = supabase.from('people').select('name,full_name,employee_code,pay_type,rate,weekly_salary,home_dept,std_hours,active,ignore_clock_ins').eq('company_id', m.companies.id).order('name');
    if (active_only) q = q.eq('active', true);
    const { data, error } = await q;
    if (error) return fail(error.message);
    return ok({ count: (data || []).length, people: data });
  });

  server.registerTool('save_people', {
    description: 'Owner only. Add or update people from the payroll system: new hires, pay rate changes, salaries, home department, terminations. Matches existing people by employee code, then by name. A rate change is kept in rate history starting on rates_start, so older weeks keep the old rate. Set mark_others_inactive only when you are sending the full active hourly roster.',
    inputSchema: z.object({
      company_id: cidArg,
      people: z.array(z.object({
        name: z.string().min(1).describe('Name as the POS time clock shows it, for example "Jane D"'),
        full_name: z.string().optional(), employee_code: z.string().optional(),
        pay_type: z.enum(['Hourly', 'Salary', 'Temp']).optional(),
        rate: z.number().nonnegative().optional().describe('Hourly rate, gross'),
        weekly_salary: z.number().nonnegative().optional(),
        home_dept: z.string().optional().describe('Department name from get_setup'),
        std_hours: z.number().nonnegative().optional().describe('Standard hours per week, salaried people'),
        active: z.boolean().optional()
      })).min(1).max(500),
      rates_start: z.string().optional().describe('YYYY-MM-DD the new rates start. Default: today'),
      mark_others_inactive: z.boolean().default(false)
    })
  }, async ({ company_id, people, rates_start, mark_others_inactive }) => {
    const m = await company(supabase, company_id, true), cid = m.companies.id;
    const eff = ymd(rates_start) ? rates_start : new Date().toISOString().slice(0, 10);
    const { data: cur, error } = await supabase.from('people').select('*').eq('company_id', cid);
    if (error) return fail(error.message);
    const { data: hist } = await supabase.from('pay_rate_history').select('person').eq('company_id', cid);
    const hasHist = new Set((hist || []).map((h) => low(h.person)));
    const byCode = {}, byName = {};
    (cur || []).forEach((p) => { if (p.employee_code) byCode[low(p.employee_code)] = p; byName[low(p.name)] = p; });
    const seen = new Set(), out = { added: [], updated: [], rate_changes: [], made_inactive: [] };
    for (const p of people) {
      const ex = (p.employee_code && byCode[low(p.employee_code)]) || byName[low(p.name)];
      const row = { company_id: cid, name: ex ? ex.name : p.name.trim() };
      for (const k of ['full_name', 'employee_code', 'pay_type', 'rate', 'weekly_salary', 'home_dept', 'std_hours', 'active']) if (p[k] !== undefined) row[k] = p[k];
      if (!ex) {
        if (row.active === undefined) row.active = true;
        const { error: e } = await supabase.from('people').insert(row);
        if (e) return fail('Could not add ' + p.name + ': ' + e.message);
        out.added.push(row.name);
      } else {
        const changed = Object.keys(row).some((k) => k !== 'company_id' && String(row[k] ?? '') !== String(ex[k] ?? ''));
        if (changed) {
          const { error: e } = await supabase.from('people').update(row).eq('id', ex.id);
          if (e) return fail('Could not update ' + ex.name + ': ' + e.message);
          out.updated.push(ex.name);
        }
        const rateMoved = (p.rate !== undefined && Number(p.rate) !== Number(ex.rate || 0)) || (p.weekly_salary !== undefined && Number(p.weekly_salary) !== Number(ex.weekly_salary || 0));
        if (rateMoved) {
          const dept = row.home_dept || ex.home_dept || '';
          if (!hasHist.has(low(ex.name))) await supabase.from('pay_rate_history').insert({ company_id: cid, person: ex.name, dept, effective: '2000-01-01', rate: ex.rate, weekly_salary: ex.weekly_salary });
          await supabase.from('pay_rate_history').insert({ company_id: cid, person: ex.name, dept, effective: eff, rate: row.rate ?? ex.rate, weekly_salary: row.weekly_salary ?? ex.weekly_salary });
          out.rate_changes.push(ex.name);
        }
      }
      seen.add(low(row.name));
    }
    if (mark_others_inactive) {
      for (const p of (cur || []).filter((x) => x.active && x.pay_type !== 'Salary' && !seen.has(low(x.name)))) {
        await supabase.from('people').update({ active: false }).eq('id', p.id);
        out.made_inactive.push(p.name);
      }
    }
    await logIt(supabase, cid, null, `people: ${out.added.length} added, ${out.updated.length} updated, ${out.rate_changes.length} rate changes`);
    return ok(out);
  });

  server.registerTool('save_paid_not_worked', {
    description: 'Owner only. Holiday, vacation/sick (PTO) and bonus pay from processed payroll for one pay week. Counted in labor $; the hours are not counted as worked. Salaried people are skipped for Holiday and PTO (already inside salary). Replaces what this connector saved for that week before. Reimbursements are never labor, so never send them.',
    inputSchema: z.object({
      company_id: cidArg,
      week_start: z.string().describe('First day of the pay week, YYYY-MM-DD'),
      rows: z.array(z.object({ person: z.string().min(1), kind: z.enum(['Holiday', 'PTO', 'Bonus']), amount: z.number(), dept: z.string().optional().describe('Department name; default is the person\u2019s home department') })).max(1000)
    })
  }, async ({ company_id, week_start, rows }) => {
    if (!ymd(week_start)) return fail('week_start must be YYYY-MM-DD.');
    const m = await company(supabase, company_id, true), cid = m.companies.id;
    const { data: ppl } = await supabase.from('people').select('name,pay_type,home_dept').eq('company_id', cid);
    const P = Object.fromEntries((ppl || []).map((p) => [low(p.name), p]));
    const keep = [], skipped = [];
    for (const r of rows) {
      const p = P[low(r.person)];
      if (p && p.pay_type === 'Salary' && r.kind !== 'Bonus') { skipped.push(r.person + ' (salaried)'); continue; }
      if (!r.amount) continue;
      keep.push({ company_id: cid, week_start, person: p ? p.name : r.person, dept: r.dept || (p && p.home_dept) || 'Unassigned', kind: r.kind, amount: r.amount, source: 'claude' });
    }
    await supabase.from('weekly_extras').delete().eq('company_id', cid).eq('week_start', week_start).eq('source', 'claude');
    if (keep.length) { const { error } = await supabase.from('weekly_extras').insert(keep); if (error) return fail(error.message); }
    const unknown = rows.filter((r) => !P[low(r.person)]).map((r) => r.person);
    await logIt(supabase, cid, week_start, `paid not worked: ${keep.length} rows`);
    return ok({ saved: keep.length, skipped, not_in_people_and_pay: [...new Set(unknown)] });
  });

  server.registerTool('save_days_off', {
    description: 'Owner only. Approved time off: who was out and on which day (Vacation, Sick, Personal), or a whole-business closure (person "ALL", kind Holiday or Plant closed). For salaried people, days off come off their standard hours. Skips days already saved for that person.',
    inputSchema: z.object({
      company_id: cidArg,
      rows: z.array(z.object({ person: z.string().min(1).describe('Name as in People and pay, or ALL'), day: z.string(), kind: z.enum(['Vacation', 'Sick', 'Personal', 'Holiday', 'Plant closed']), hours: z.number().nonnegative().optional(), note: z.string().max(200).optional() })).max(1000)
    })
  }, async ({ company_id, rows }) => {
    const m = await company(supabase, company_id, true), cid = m.companies.id;
    const bad = rows.filter((r) => !ymd(r.day));
    if (bad.length) return fail('Every day must be YYYY-MM-DD.');
    const days = [...new Set(rows.map((r) => r.day))];
    const { data: have } = await supabase.from('days_off').select('person,day').eq('company_id', cid).in('day', days);
    const H = new Set((have || []).map((h) => low(h.person) + '|' + h.day));
    const add = rows.filter((r) => !H.has(low(r.person) + '|' + r.day)).map((r) => ({ company_id: cid, person: r.person, day: r.day, kind: r.kind, hours: r.hours ?? null, note: r.note || null }));
    if (add.length) { const { error } = await supabase.from('days_off').insert(add); if (error) return fail(error.message); }
    await logIt(supabase, cid, null, `days off: ${add.length} added`);
    return ok({ added: add.length, already_saved: rows.length - add.length });
  });

  server.registerTool('save_hours', {
    description: 'Owner only. Worked hours from a payroll time clock that is not the POS (for example maintenance staff who clock in through the payroll app), for one pay week. Each row is a person, the job or labor code they clocked into, and regular and overtime hours (overtime on the job they were in when they passed 40). The job is put in a department using the labor codes in Setup; anything not matched shows as Unmapped in Data checks. Replaces what this connector saved for that week before.',
    inputSchema: z.object({
      company_id: cidArg,
      week_start: z.string().describe('First day of the pay week, YYYY-MM-DD'),
      rows: z.array(z.object({ person: z.string().min(1), job: z.string().min(1).describe('Job or labor code, for example "Plant Maintenance"'), reg_hours: z.number().nonnegative(), ot_hours: z.number().nonnegative().default(0) })).max(2000)
    })
  }, async ({ company_id, week_start, rows }) => {
    if (!ymd(week_start)) return fail('week_start must be YYYY-MM-DD.');
    const m = await company(supabase, company_id, true), cid = m.companies.id, st = m.companies.settings || {};
    const agg = {};
    for (const r of rows) {
      const dept = deptOfCode(st, r.job), k = r.person + '|' + dept + '|' + r.job;
      const a = agg[k] = agg[k] || { company_id: cid, week_start, person: r.person.trim(), dept, task: r.job.trim(), reg_hours: 0, ot_hours: 0, source: 'claude' };
      a.reg_hours += r.reg_hours; a.ot_hours += r.ot_hours || 0;
    }
    const add = Object.values(agg).map((a) => ({ ...a, reg_hours: Math.round(a.reg_hours * 100) / 100, ot_hours: Math.round(a.ot_hours * 100) / 100 }));
    await supabase.from('weekly_grid').delete().eq('company_id', cid).eq('week_start', week_start).eq('source', 'claude');
    if (add.length) { const { error } = await supabase.from('weekly_grid').insert(add); if (error) return fail(error.message); }
    await logIt(supabase, cid, week_start, `hours: ${add.length} rows`);
    return ok({ saved: add.length, unmapped_jobs: [...new Set(add.filter((a) => a.dept === 'Unmapped').map((a) => a.task))] });
  });

  server.registerTool('get_week', {
    description: 'One pay week by department: paid hours, overtime hours, pieces, and sales (assembled and incoming), plus total incoming sales. Labor dollars and labor % are shown in the app, where every number can be clicked for its math.',
    inputSchema: z.object({ company_id: cidArg, week_start: z.string().optional().describe('YYYY-MM-DD. Default: the latest week pulled') }), annotations: { readOnlyHint: true }
  }, async ({ company_id, week_start }) => {
    const m = await company(supabase, company_id), cid = m.companies.id;
    let wk = week_start;
    if (!ymd(wk)) { const { data } = await supabase.from('weekly_grid').select('week_start').eq('company_id', cid).order('week_start', { ascending: false }).limit(1); wk = data && data[0] ? data[0].week_start : null; }
    if (!wk) return ok({ message: 'No weeks pulled yet.' });
    const q = (t, cols) => supabase.from(t).select(cols).eq('company_id', cid).eq('week_start', wk).limit(10000);
    const [g, s, c] = await Promise.all([q('weekly_grid', 'dept,reg_hours,ot_hours'), q('weekly_sales', 'kind,dept,store,sales'), q('weekly_counts', 'kind,dept,value')]);
    const D = {};
    (g.data || []).forEach((r) => { const d = D[r.dept] = D[r.dept] || { hours: 0, ot_hours: 0 }; d.hours += +r.reg_hours + +r.ot_hours; d.ot_hours += +r.ot_hours; });
    const round = (o) => { Object.values(o).forEach((d) => { for (const k in d) d[k] = Math.round(d[k] * 100) / 100; }); return o; };
    const sales = { assembled_by_pos_department: {}, incoming_by_store: {} };
    (s.data || []).forEach((r) => { const b = r.kind === 'incoming' ? sales.incoming_by_store : sales.assembled_by_pos_department, k = r.kind === 'incoming' ? r.store : r.dept; b[k] = Math.round(((b[k] || 0) + +r.sales) * 100) / 100; });
    const pieces = {};
    (c.data || []).forEach((r) => { const k = r.kind + ': ' + r.dept; pieces[k] = (pieces[k] || 0) + +r.value; });
    return ok({ week_start: wk, hours_by_department: round(D), sales, pieces_and_pounds: pieces, total_incoming: Math.round(Object.values(sales.incoming_by_store).reduce((a, v) => a + v, 0) * 100) / 100 });
  });
}

Deno.serve(
  pipeline(
    [withOAuthProtectedResource(), withSupabase({ auth: 'user' })],
    async (req, { supabase }) => {
      const handler = createMcpHandler(() => {
        const server = new McpServer({ name: 'CleanPulse', version: '1.0.0' });
        tools(server, supabase);
        return server;
      });
      return handler.fetch(req);
    }
  )
);
