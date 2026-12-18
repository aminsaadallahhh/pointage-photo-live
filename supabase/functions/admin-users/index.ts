// Supabase Edge Function: lets admins and company-wide HR create employee accounts
// from the app, without exposing the service role key to the browser.
// Deploy: supabase functions deploy admin-users
// The function reads SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY,
// which Supabase provides automatically to Edge Functions.
import { createClient } from "npm:@supabase/supabase-js@2.120.1";

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json(405, { error: "Méthode non autorisée." });

  const url = Deno.env.get("SUPABASE_URL")!;
  // 1. Who is calling? Checked with the caller's own token and the database's own rule.
  const asCaller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: me } = await asCaller.auth.getUser();
  if (!me?.user) return json(401, { error: "Non connecté." });
  const { data: roles } = await asCaller.from("user_roles").select("role, department_id").eq("user_id", me.user.id);
  const allowed = (roles ?? []).some(r => r.role === "super_admin" || r.role === "admin" || (r.role === "hr_manager" && !r.department_id));
  if (!allowed) return json(403, { error: "Action réservée aux administrateurs et aux RH." });

  // 2. Validate input
  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").trim().toLowerCase();
  const fullName = String(body.full_name ?? "").trim();
  if (body.action !== "invite") return json(400, { error: "Action inconnue." });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "Adresse e-mail invalide." });
  if (fullName.length < 2) return json(400, { error: "Nom obligatoire." });

  // 3. Create the account with the service key (server side only)
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { full_name: fullName },
    redirectTo: Deno.env.get("APP_URL") ?? undefined,
  });
  if (error) return json(400, { error: /already/i.test(error.message) ? "Un compte existe déjà avec cet e-mail." : error.message });
  return json(200, { id: data.user?.id, message: `Invitation envoyée à ${email}.` });
});
