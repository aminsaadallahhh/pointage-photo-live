// Serves a TEST COPY of the legacy app pointed at the local devstack (never the real project).
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const anon = await (await fetch("http://localhost:54321/anon-key")).json();
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
http.createServer((req, res) => {
  let p = new URL(req.url, "http://x").pathname; if (p === "/") p = "/index.html";
  const f = path.join(root, p); if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(f);
  if (p === "/app.js") body = body.toString()
    .replace(/const SUPABASE_URL = ".*?";/, 'const SUPABASE_URL = "http://localhost:54321";')
    .replace(/const SUPABASE_PUBLISHABLE_KEY = ".*?";/, `const SUPABASE_PUBLISHABLE_KEY = "${anon.key}";`);
  res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); res.end(body);
}).listen(5500, () => console.log("legacy test copy on http://localhost:5500"));
