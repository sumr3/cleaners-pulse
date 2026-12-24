// CleanPulse "Ask" — answers an owner's or manager's question about their own numbers.
// The browser sends only what that person can already see on screen (RLS-filtered, pay left out
// when they can't see pay). This function checks they are signed in, adds the CleanPulse rules,
// and asks Claude. The API key lives only in this function's secrets (ANTHROPIC_API_KEY).
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const RULES = `You are CleanPulse's helper inside a dry cleaner's labor dashboard. Answer the owner's or manager's question using ONLY the data in <data>. Be short and plain: 1 to 5 sentences or a few bullets, numbers rounded sensibly, dollars with $.
How CleanPulse figures things:
- Pieces per labor hour (PPLH) = pieces ÷ labor hours. Plant PPLH adds up production departments' pieces and hours.
- Labor % = labor dollars ÷ that department's sales base. Sales bases: Assembled (its own assembled sales), Produced sales, Incoming: stores, Incoming: routes, Incoming: all, or No sales (watch only). Sales never include tax.
- Labor dollars = gross wages only (no employer taxes). Holiday, vacation/sick (PTO) and bonus pay count in labor dollars but PTO hours are not worked hours. Reimbursements are never labor.
- Overtime: every hour after 40 in the pay week is overtime, charged to whatever the person was clocked into at that moment, so overtime can land in several departments.
- Hours go to the labor code the person clocked into, not their job title. Salaried pay is added to the person's home department.
- Departments marked "leave out" count toward a person's 40 hours but are left out of every total.
- Goals start from the Golden Rules; owners can change them on the Goals page. Status is good when PPLH is at or above goal and labor % at or below goal.
- Numbers come from the POS (hours, pieces, sales), the assembly system such as Wesvic (pieces by presser), and payroll (pay, salaries, PTO, bonuses).
If the person says a number or rule is wrong: you can't change anything. Explain exactly where that number comes from, then say where to fix it: a wrong department, sales base or labor code goes in Setup; a goal goes on the Goals page; a wrong clock-in or sale is fixed in the POS and shows up on the next pull; pay is fixed in People and pay or payroll. Tell them to tap "This is wrong" under your answer to send it to the person who runs CleanPulse.
If the answer isn't in the data, say what's missing and where it would come from. Never guess or invent numbers. Never give pay for people when the data doesn't include pay. Point to the CleanPulse page where they can check it (Dashboard, Pulse Check, Weekly Payroll, Goals, Setup, Where numbers come from).`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Use POST.' }, 405);
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  if (!key) return reply({ error: 'Ask isn\u2019t turned on yet. The owner of this CleanPulse site needs to add its AI key.' }, 503);

  const auth = req.headers.get('Authorization') || '';
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return reply({ error: 'Sign in first.' }, 401);

  let body: { question?: string; data?: unknown; history?: { q: string; a: string }[] };
  try { body = await req.json(); } catch { return reply({ error: 'Bad request.' }, 400); }
  const q = String(body.question || '').trim().slice(0, 600);
  if (!q) return reply({ error: 'Type a question.' }, 400);
  const data = JSON.stringify(body.data ?? {}).slice(0, 120000);
  const hist = (body.history || []).slice(-4).flatMap((h) => [
    { role: 'user', content: String(h.q).slice(0, 600) },
    { role: 'assistant', content: String(h.a).slice(0, 2000) },
  ]);

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: Deno.env.get('ASK_MODEL') || 'claude-haiku-5-5',
      max_tokens: 700,
      system: RULES + '\n<data>\n' + data + '\n</data>',
      messages: [...hist, { role: 'user', content: q }],
    }),
  });
  if (!r.ok) return reply({ error: 'The AI didn\u2019t answer (' + r.status + '). Try again in a minute.' }, 502);
  const j = await r.json();
  const text = (j.content || []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n').trim();
  return reply({ answer: text || 'No answer came back. Try asking another way.' });
});
