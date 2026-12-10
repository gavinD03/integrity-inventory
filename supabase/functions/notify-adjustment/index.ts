// Emails the owner about a PIN-locked inventory edit. Called by a database trigger (pg_net) with { id }.
// It only sends for an edit that exists in inventory_edits and hasn't been emailed yet, so calling it can't
// invent an email or send one twice. Secrets: GMAIL_USER, GMAIL_APP_PASSWORD (same as quote emails).
import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6.9.16';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const usd = (n: number) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let id = '';
  try { id = String((await req.json()).id ?? ''); } catch { return json({ error: 'Invalid JSON' }, 400); }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'Bad id' }, 400);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: e } = await admin.from('inventory_edits').select('*').eq('id', id).maybeSingle();
  if (!e) return json({ error: 'Not found' }, 404);
  if (e.emailed_at) return json({ ok: true, already: true });

  const fail = async (msg: string, status = 500) => { await admin.from('inventory_edits').update({ email_error: msg }).eq('id', id); return json({ error: msg }, status); };
  const user = Deno.env.get('GMAIL_USER'); const pass = Deno.env.get('GMAIL_APP_PASSWORD');
  if (!user || !pass) return fail('Email not set up (GMAIL_USER / GMAIL_APP_PASSWORD)', 400);

  const [{ data: who }, { data: loc }, { data: settings }, { data: tix }] = await Promise.all([
    admin.from('profiles').select('full_name, email').eq('id', e.created_by).maybeSingle(),
    admin.from('locations').select('name').eq('id', e.location_id).maybeSingle(),
    admin.from('app_settings').select('adjust_notify_email').eq('id', 1).maybeSingle(),
    admin.from('tickets').select('number').in('id', e.ticket_ids ?? []),
  ]);
  const to = settings?.adjust_notify_email || 'dandywater@gmail.com';
  const by = who?.full_name || who?.email || 'Unknown user';
  const where = loc?.name ?? 'Unknown location';
  const when = new Date(e.created_at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
  const lines = (e.lines ?? []) as { name: string; sku: string | null; before: number; after: number; delta: number; unit_cost: number | null }[];
  const tickets = (tix ?? []).map((t) => 'AD-' + String(t.number).padStart(4, '0')).join(', ');
  const val = Number(e.value_change) || 0;

  const text = [
    `Inventory was edited directly (PIN-locked adjustment).`, ``,
    `By: ${by}`, `When: ${when}`, `Location: ${where}`, `Reason: ${e.reason}`, `Value change: ${usd(val)}`, tickets ? `Tickets: ${tickets}` : '', ``,
    ...lines.map((l) => `${l.name}${l.sku ? ` (${l.sku})` : ''}: ${l.before} -> ${l.after} (${l.delta > 0 ? '+' : ''}${l.delta})${Number(l.unit_cost) > 0 ? `  ${usd(l.delta * Number(l.unit_cost))}` : ''}`),
  ].filter((x) => x !== '').join('\n');
  const rows = lines.map((l) => `<tr><td style="padding:4px 10px">${esc(l.name)}${l.sku ? ` <span style="color:#777">${esc(l.sku)}</span>` : ''}</td><td style="padding:4px 10px;text-align:right">${l.before}</td><td style="padding:4px 10px;text-align:right">${l.after}</td><td style="padding:4px 10px;text-align:right;color:${l.delta < 0 ? '#b42318' : '#1e7a45'}">${l.delta > 0 ? '+' : ''}${l.delta}</td><td style="padding:4px 10px;text-align:right">${Number(l.unit_cost) > 0 ? usd(l.delta * Number(l.unit_cost)) : '—'}</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#141a17">
    <p><b>Inventory was edited directly</b> (PIN-locked adjustment).</p>
    <table style="border-collapse:collapse;margin-bottom:12px">
      <tr><td style="color:#777;padding:2px 10px 2px 0">By</td><td>${esc(by)}</td></tr>
      <tr><td style="color:#777;padding:2px 10px 2px 0">When</td><td>${esc(when)}</td></tr>
      <tr><td style="color:#777;padding:2px 10px 2px 0">Location</td><td>${esc(where)}</td></tr>
      <tr><td style="color:#777;padding:2px 10px 2px 0">Reason</td><td>${esc(e.reason)}</td></tr>
      <tr><td style="color:#777;padding:2px 10px 2px 0">Value change</td><td><b>${usd(val)}</b></td></tr>
      ${tickets ? `<tr><td style="color:#777;padding:2px 10px 2px 0">Tickets</td><td>${esc(tickets)}</td></tr>` : ''}
    </table>
    <table style="border-collapse:collapse;border:1px solid #ddd"><tr style="background:#f3f2ee"><th style="padding:4px 10px;text-align:left">Item</th><th style="padding:4px 10px">Was</th><th style="padding:4px 10px">Now</th><th style="padding:4px 10px">Change</th><th style="padding:4px 10px">Value</th></tr>${rows}</table>
  </div>`;

  try {
    await nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } }).sendMail({
      from: `"IWT Inventory" <${user}>`, to, subject: `Inventory edited: ${lines.length} item${lines.length === 1 ? '' : 's'} at ${where} by ${by} (${usd(val)})`, text, html,
    });
  } catch (err) {
    return fail(`Couldn't send: ${(err as Error).message ?? err}`, 502);
  }
  await admin.from('inventory_edits').update({ emailed_at: new Date().toISOString(), email_error: null }).eq('id', id);
  return json({ ok: true, to });
});
