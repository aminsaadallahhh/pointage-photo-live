// LOCAL DEVELOPMENT ONLY. Never deploy.
// A minimal stand-in for the parts of Supabase the apps use, so they can be
// tested end to end against the real migrations and RLS without Docker:
//   /auth/v1/*     password sign-in, refresh, user, logout (HS256 JWT)
//   /rest/v1/*     proxied to a local PostgREST
//   /storage/v1/*  upload, signed URLs, download, delete for private buckets,
//                  with storage.objects rows written under the caller's role so
//                  the real storage policies apply.
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const PORT = Number(process.env.PORT || 54321);
const PGRST = process.env.PGRST_URL || "http://127.0.0.1:3000";
const SECRET = process.env.JWT_SECRET || "local-dev-secret-local-dev-secret-0001";
const FILES = process.env.FILES_DIR || path.resolve("storage-files");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || "postgresql://postgres@%2Ftmp:54329/pointage_dev" });
fs.mkdirSync(FILES, { recursive: true });

const b64u = b => Buffer.from(b).toString("base64url");
export function sign(payload, ttl = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const body = { iat: now, exp: now + ttl, ...payload };
  const h = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" })), p = b64u(JSON.stringify(body));
  return `${h}.${p}.${crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")}`;
}
function verify(token) {
  try {
    const [h, p, s] = String(token || "").split(".");
    const good = crypto.createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url");
    if (!s || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return null;
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    return claims.exp > Date.now() / 1000 ? claims : null;
  } catch { return null; }
}
export const ANON_KEY = sign({ role: "anon" }, 10 * 365 * 86400);

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...cors, ...headers });
  res.end(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body));
};
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, apikey, content-type, x-client-info, prefer, range, x-upsert, accept-profile, content-profile, cache-control, x-supabase-api-version",
  "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
  "access-control-expose-headers": "content-range, content-location",
};
const readBody = req => new Promise(r => { const c = []; req.on("data", d => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
const claimsOf = req => verify((req.headers.authorization || "").replace(/^Bearer\s+/i, ""));

// Run SQL as the caller (role + JWT claims), so RLS decides.
async function asCaller(claims, fn) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true), set_config('role', $2, true)",
      [JSON.stringify(claims), claims.role === "authenticated" ? "authenticated" : "anon"]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) { await c.query("rollback").catch(() => {}); throw e; }
  finally { c.release(); }
}

function session(user) {
  const access = sign({ sub: user.id, email: user.email, role: "authenticated", aud: "authenticated" });
  const refresh = sign({ sub: user.id, typ: "refresh" }, 30 * 86400);
  return { access_token: access, token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: refresh, user: { id: user.id, aud: "authenticated", role: "authenticated", email: user.email,
      app_metadata: { provider: "email" }, user_metadata: user.raw_user_meta_data || {}, created_at: user.created_at } };
}

async function auth(req, res, url) {
  const route = url.pathname.replace("/auth/v1", "");
  if (route === "/token" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    const grant = url.searchParams.get("grant_type");
    let user;
    if (grant === "password") {
      const r = await pool.query("select * from auth.users where lower(email) = lower($1) and encrypted_password = crypt($2, encrypted_password)", [body.email, body.password]);
      user = r.rows[0];
      if (!user) return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", code: "invalid_credentials", msg: "Invalid login credentials" });
    } else if (grant === "refresh_token") {
      const c = verify(body.refresh_token);
      if (!c || c.typ !== "refresh") return send(res, 400, { error: "invalid_grant", error_description: "Invalid Refresh Token" });
      user = (await pool.query("select * from auth.users where id = $1", [c.sub])).rows[0];
    } else return send(res, 400, { error: "unsupported_grant_type" });
    return send(res, 200, session(user));
  }
  if (route === "/user" && req.method === "GET") {
    const c = claimsOf(req);
    if (!c?.sub) return send(res, 401, { msg: "invalid JWT" });
    const user = (await pool.query("select * from auth.users where id = $1", [c.sub])).rows[0];
    return send(res, 200, session(user).user);
  }
  if (route === "/logout") return send(res, 204);
  return send(res, 404, { msg: "not found" });
}

async function storage(req, res, url) {
  const parts = url.pathname.replace("/storage/v1/object/", "").split("/").map(decodeURIComponent);
  const claims = claimsOf(req);
  // download through a signed URL
  if (parts[0] === "sign" && req.method === "GET") {
    const t = verify(url.searchParams.get("token"));
    const key = parts.slice(1).join("/");
    if (!t || t.url !== key) return send(res, 400, { error: "InvalidSignature" });
    const file = path.join(FILES, key);
    if (!fs.existsSync(file)) return send(res, 404, { error: "not_found" });
    res.writeHead(200, { "content-type": "image/jpeg", ...cors }); return fs.createReadStream(file).pipe(res);
  }
  if (!claims) return send(res, 401, { error: "Unauthorized", message: "invalid JWT" });
  if (parts[0] === "sign" && req.method === "POST") {
    const bucket = parts[1];
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    const single = parts.length > 2 ? parts.slice(2).join("/") : null;
    const paths = single ? [single] : body.paths || [];
    const visible = await asCaller(claims, c => c.query("select name from storage.objects where bucket_id = $1 and name = any($2)", [bucket, paths]));
    const ok = new Set(visible.rows.map(r => r.name));
    const mk = p => `/object/sign/${bucket}/${p}?token=${sign({ url: `${bucket}/${p}` }, body.expiresIn || 60)}`;
    if (single) return ok.has(single) ? send(res, 200, { signedURL: mk(single) }) : send(res, 400, { statusCode: "404", error: "not_found", message: "Object not found" });
    return send(res, 200, paths.map(p => ok.has(p) ? { path: p, signedURL: mk(p), error: null } : { path: p, signedURL: null, error: "Either the object does not exist or you do not have access to it" }));
  }
  const bucket = parts[0], name = parts.slice(1).join("/");
  if (req.method === "POST" && name) {
    const data = await readBody(req);
    try {
      await asCaller(claims, c => c.query("insert into storage.objects(bucket_id, name, owner) values ($1, $2, $3)", [bucket, name, claims.sub]));
    } catch (e) { return send(res, 400, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy: " + e.message }); }
    const file = path.join(FILES, bucket, name);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data);
    return send(res, 200, { Key: `${bucket}/${name}`, Id: crypto.randomUUID() });
  }
  if (req.method === "DELETE" && !name) {
    const body = JSON.parse((await readBody(req)).toString() || "{}");
    const r = await asCaller(claims, c => c.query("delete from storage.objects where bucket_id = $1 and name = any($2) returning name", [bucket, body.prefixes || []]));
    for (const row of r.rows) fs.rmSync(path.join(FILES, bucket, row.name), { force: true });
    return send(res, 200, r.rows.map(x => ({ name: x.name })));
  }
  return send(res, 404, { error: "not_found" });
}

// Same contract as supabase/functions/admin-users (account creation for admins/HR).
async function functions(req, res, url) {
  if (url.pathname !== "/functions/v1/admin-users" || req.method !== "POST") return send(res, 404, { error: "not found" });
  const claims = claimsOf(req);
  if (!claims?.sub) return send(res, 401, { error: "Non connecté." });
  const ok = await asCaller(claims, c => c.query("select private.is_company_wide() as ok"));
  if (!ok.rows[0].ok) return send(res, 403, { error: "Action réservée aux administrateurs et aux RH." });
  const body = JSON.parse((await readBody(req)).toString() || "{}");
  const email = String(body.email || "").trim().toLowerCase(), name = String(body.full_name || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return send(res, 400, { error: "Adresse e-mail invalide." });
  if (name.length < 2) return send(res, 400, { error: "Nom obligatoire." });
  try {
    const r = await pool.query("insert into auth.users(email, raw_user_meta_data, encrypted_password) values ($1, $2, crypt('test1234', gen_salt('bf'))) returning id",
      [email, { full_name: name }]);
    return send(res, 200, { id: r.rows[0].id, message: `Invitation envoyée à ${email}.` });
  } catch (e) { return send(res, 400, { error: /duplicate/.test(e.message) ? "Un compte existe déjà avec cet e-mail." : e.message }); }
}

async function rest(req, res, url) {
  const target = PGRST + url.pathname.replace("/rest/v1", "") + url.search;
  const body = ["GET", "HEAD"].includes(req.method) ? undefined : await readBody(req);
  const headers = { ...req.headers }; delete headers.host; delete headers["content-length"]; delete headers.apikey;
  const r = await fetch(target, { method: req.method, headers, body });
  const out = Buffer.from(await r.arrayBuffer());
  const h = { ...cors }; r.headers.forEach((v, k) => { if (!["content-length", "transfer-encoding", "connection"].includes(k)) h[k] = v; });
  res.writeHead(r.status, h); res.end(out);
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  try {
    if (req.method === "OPTIONS") return send(res, 204);
    if (url.pathname.startsWith("/auth/v1")) return await auth(req, res, url);
    if (url.pathname.startsWith("/rest/v1")) return await rest(req, res, url);
    if (url.pathname.startsWith("/storage/v1/object")) return await storage(req, res, url);
    if (url.pathname.startsWith("/functions/v1/")) return await functions(req, res, url);
    if (url.pathname === "/anon-key") return send(res, 200, { key: ANON_KEY });
    send(res, 404, { msg: "not found" });
  } catch (e) { console.error(e); send(res, 500, { message: e.message }); }
}).listen(PORT, () => console.log(`devstack on http://localhost:${PORT}  anon key: ${ANON_KEY}`));
