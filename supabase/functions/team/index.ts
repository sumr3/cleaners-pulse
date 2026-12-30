// CleanPulse "Team" — lets a company owner invite people, change what they can see, and remove access.
// Only an owner of that company can use it (checked here with the caller's own sign-in).
// Data access itself is enforced by the database rules (memberships + can_see_dept / can_see_pay),
// so removing someone's membership cuts off their data at once.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const ROLES = ['owner', 'manager', 'viewer'];
const SITE = Deno.env.get('SITE_URL') || 'https://getcleanpulse.com';
const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const auth = req.headers.get('Authorization') || '';
  const me = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
  const { data: u } = await me.auth.getUser();
  if (!u?.user) return reply({ error: 'Sign in first.' }, 401);

  let body: { action?: string; company_id?: string; email?: string; user_id?: string; role?: string; departments?: string[]; can_see_pay?: boolean };
  try { body = await req.json(); } catch { return reply({ error: 'Bad request.' }, 400); }
  const cid = String(body.company_id || '');
  if (!cid) return reply({ error: 'Missing company.' }, 400);

  // Owner check uses the caller's own token, so two-step sign-in (mfa_ok) applies too.
  const { data: role } = await me.rpc('my_role', { c: cid });
  if (role !== 'owner') return reply({ error: 'Only an owner can manage the team.' }, 403);

  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const owners = async () => {
    const { count } = await admin.from('memberships').select('user_id', { count: 'exact', head: true }).eq('company_id', cid).eq('role', 'owner');
    return count || 0;
  };
  const cleanDepts = (d: unknown) => Array.isArray(d) ? [...new Set(d.map((x) => String(x).trim()).filter(Boolean))].slice(0, 50) : [];
  const action = body.action || 'list';

  if (action === 'list') {
    const { data: rows, error } = await admin.from('memberships').select('user_id,role,departments,can_see_pay').eq('company_id', cid);
    if (error) return reply({ error: error.message }, 500);
    const out = [];
    for (const r of rows || []) {
      const { data: au } = await admin.auth.admin.getUserById(r.user_id);
      const x = au?.user;
      out.push({ ...r, email: x?.email || '', last_sign_in_at: x?.last_sign_in_at || null, invited_at: x?.invited_at || null, me: r.user_id === u.user.id });
    }
    out.sort((a, b) => (a.role === 'owner' ? 0 : 1) - (b.role === 'owner' ? 0 : 1) || a.email.localeCompare(b.email));
    return reply({ members: out });
  }

  if (action === 'resend') {
    // Only for someone who has never signed in: start their invite over so they get a fresh invite email.
    const uid0 = String(body.user_id || '');
    const { data: m0 } = await admin.from('memberships').select('role,departments,can_see_pay').eq('company_id', cid).eq('user_id', uid0).maybeSingle();
    if (!m0) return reply({ error: 'That person isn\u2019t on this team.' }, 404);
    const { data: au0 } = await admin.auth.admin.getUserById(uid0);
    const x0 = au0?.user;
    if (!x0?.email) return reply({ error: 'Could not find that person.' }, 404);
    if (x0.last_sign_in_at) return reply({ error: 'They\u2019ve already signed in. They can use Email me a sign-in link on the sign-in page.' }, 400);
    const { count: other } = await admin.from('memberships').select('user_id', { count: 'exact', head: true }).eq('user_id', uid0).neq('company_id', cid);
    if (other) return reply({ error: 'They belong to another company too, so they can\u2019t be re-invited from here. They can use Email me a sign-in link.' }, 400);
    const { error: de } = await admin.auth.admin.deleteUser(uid0);
    if (de) return reply({ error: 'Could not resend: ' + de.message }, 500);
    body = { ...body, action: 'invite', email: x0.email, role: m0.role, departments: m0.departments || [], can_see_pay: m0.can_see_pay };
  }

  if (body.action === 'invite' || action === 'invite') {
    const email = String(body.email || '').trim().toLowerCase();
    const r = String(body.role || 'manager').toLowerCase();
    if (!emailOk(email)) return reply({ error: 'Enter a valid email.' }, 400);
    if (!ROLES.includes(r)) return reply({ error: 'Pick a role.' }, 400);
    const departments = r === 'owner' ? [] : cleanDepts(body.departments);
    if (r !== 'owner' && !departments.length) return reply({ error: 'Pick at least one department.' }, 400);

    let userId = '';
    let sent = 'invite';
    const { data: co } = await admin.from('companies').select('name').eq('id', cid).maybeSingle();
    const inviter = String(u.user.user_metadata?.full_name || u.user.email || '');
    const inv = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: SITE, data: { company: co?.name || '', invited_by: inviter, role: r } });
    if (inv.data?.user?.id) userId = inv.data.user.id;
    else {
      // Already has a CleanPulse sign-in (maybe at another company): find them and email a sign-in link instead.
      const { data: found } = await admin.rpc('user_id_by_email', { e: email });
      if (!found) return reply({ error: 'Could not send the invite: ' + (inv.error?.message || 'unknown error') }, 500);
      userId = String(found);
      const anon = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!);
      const { error: le } = await anon.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: SITE } });
      sent = le ? 'none' : 'link';
    }
    const { error } = await admin.from('memberships').upsert(
      { company_id: cid, user_id: userId, role: r, departments, can_see_pay: r === 'owner' ? false : !!body.can_see_pay },
      { onConflict: 'company_id,user_id' });
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true, sent });
  }

  const uid = String(body.user_id || '');
  if (!uid) return reply({ error: 'Missing person.' }, 400);
  const { data: cur } = await admin.from('memberships').select('role').eq('company_id', cid).eq('user_id', uid).maybeSingle();
  if (!cur) return reply({ error: 'That person isn\u2019t on this team.' }, 404);

  if (action === 'update') {
    const r = String(body.role || cur.role).toLowerCase();
    if (!ROLES.includes(r)) return reply({ error: 'Pick a role.' }, 400);
    if (cur.role === 'owner' && r !== 'owner' && (await owners()) <= 1) return reply({ error: 'This is the only owner. Make someone else an owner first.' }, 400);
    const departments = r === 'owner' ? [] : cleanDepts(body.departments);
    if (r !== 'owner' && !departments.length) return reply({ error: 'Pick at least one department.' }, 400);
    const { error } = await admin.from('memberships').update({ role: r, departments, can_see_pay: r === 'owner' ? false : !!body.can_see_pay }).eq('company_id', cid).eq('user_id', uid);
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true });
  }

  if (action === 'remove') {
    if (cur.role === 'owner' && (await owners()) <= 1) return reply({ error: 'This is the only owner. Make someone else an owner first.' }, 400);
    const { error } = await admin.from('memberships').delete().eq('company_id', cid).eq('user_id', uid);
    if (error) return reply({ error: error.message }, 500);
    return reply({ ok: true });
  }

  return reply({ error: 'Unknown action.' }, 400);
});
