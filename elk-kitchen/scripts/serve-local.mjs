// ELK Kitchen on Metatron: one small server, no cloud.
//   • serves the build in dist/ (SPA fallback) on its own origin
//   • proxies /rest/v1, /auth/v1, /api/extract and /ai/v1 to ELK Home (ELK_HOME_URL), so the app and the API share an
//     origin and ELK Home needs no change
//   • implements the part of Supabase Storage that Kitchen's photo store uses (bucket "kitchen-photos"), keeping the
//     bytes on this machine's disk, content-named by path, never overwritten, never deleted. Only a signed-in family
//     member (asked of the database itself, as /api/companion does) may read or add.
// Run:  VITE_ELK_LOCAL=1 VITE_SUPABASE_ANON_KEY=<ELK Home anon key> npm run build
//       ELK_HOME_URL=http://127.0.0.1:PORT KITCHEN_PHOTOS_DIR=~/elk-kitchen/photos node scripts/serve-local.mjs
import http from "node:http";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MAX_PHOTO = 15 * 1024 * 1024;          // same cap as kitchen-photos.sql
const BUCKET = "kitchen-photos";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2" };
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "video/mp4", "video/webm", "video/quicktime", "audio/webm", "audio/mp4", "audio/mpeg", "audio/ogg", "audio/aac"]);   // = kitchen-photos.sql
const PROXIED = [/^\/rest\/v1\//, /^\/auth\/v1\//, /^\/api\/extract$/, /^\/ai\/v1\//];

export function createKitchenServer({ upstream, distDir = path.join(here, "..", "dist"), photosDir, fetchImpl = fetch }) {
  const up = upstream.replace(/\/+$/, "");
  const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };

  async function proxy(req, res, url) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const headers = { ...req.headers }; delete headers.host; delete headers.connection; delete headers["content-length"];
    let r;
    try {
      r = await fetchImpl(up + url.pathname + url.search, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method) ? undefined : Buffer.concat(chunks), redirect: "manual" });
    } catch { return json(res, 502, { error: "ELK Home isn't answering." }); }
    const out = Object.fromEntries([...r.headers].filter(([k]) => !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)));
    res.writeHead(r.status, out); res.end(Buffer.from(await r.arrayBuffer()));
  }

  // Signed in AND a family member, decided by the database with the caller's own token. Fails closed.
  async function familyOnly(req) {
    const m = /^Bearer\s+([A-Za-z0-9._~+/=-]+)$/.exec(String(req.headers.authorization ?? "").trim());
    const apikey = String(req.headers.apikey ?? "");
    if (!m || !apikey) return false;
    try {
      const r = await fetchImpl(`${up}/rest/v1/rpc/elk_is_family_member`, { method: "POST", headers: { apikey, authorization: `Bearer ${m[1]}`, "content-type": "application/json" }, body: "{}" });
      return r.ok && (await r.json()) === true;
    } catch { return false; }
  }

  const clean = (p) => {
    const rel = decodeURIComponent(p);
    // flat or one folder deep, plain names only: no traversal, nothing hidden
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,120})?$/.test(rel) && !rel.includes("..") ? rel : null;
  };

  async function storage(req, res, url) {
    const m = /^\/storage\/v1\/object\/(?:authenticated\/)?([^/]+)\/(.+)$/.exec(url.pathname);
    if (!m || m[1] !== BUCKET) return json(res, 404, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
    if (!(await familyOnly(req))) return json(res, 403, { statusCode: "403", error: "Unauthorized", message: "Family members only" });
    const rel = clean(m[2]); if (!rel) return json(res, 400, { statusCode: "400", error: "Invalid", message: "Invalid file name" });
    const file = path.join(photosDir, ...rel.split("/"));
    if (req.method === "GET") {
      const st = await stat(file).catch(() => null);
      if (!st?.isFile()) return json(res, 404, { statusCode: "404", error: "not_found", message: "Object not found" });
      const type = await readFile(file + ".type", "utf8").catch(() => "application/octet-stream");
      res.writeHead(200, { "content-type": type, "content-length": st.size, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" });
      return createReadStream(file).pipe(res);
    }
    if (req.method === "POST") {
      const len = Number(req.headers["content-length"] ?? 0);
      if (len > MAX_PHOTO + 4096) return json(res, 413, { statusCode: "413", error: "Payload too large", message: "Photos are limited to 15 MB" });
      const chunks = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > MAX_PHOTO + 4096) return json(res, 413, { statusCode: "413", error: "Payload too large", message: "Photos are limited to 15 MB" }); chunks.push(c); }
      let blob;
      try {
        const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": String(req.headers["content-type"] ?? "") } }).formData();
        blob = [...form.values()].find((v) => typeof v !== "string");
      } catch { /* raw body upload (Blob) falls through */ }
      const type = (blob?.type || String(req.headers["content-type"] ?? "")).split(";")[0] || "application/octet-stream";
      if (!ALLOWED.has(type)) return json(res, 415, { statusCode: "415", error: "Unsupported", message: "Photos, voice notes and video clips only" });
      const bytes = blob ? Buffer.from(await blob.arrayBuffer()) : Buffer.concat(chunks);
      if (!bytes.length || bytes.length > MAX_PHOTO) return json(res, 400, { statusCode: "400", error: "Invalid", message: "Empty or too large" });
      await mkdir(path.dirname(file), { recursive: true });
      // Never overwrite: a second upload of the same name is "already exists" (Kitchen treats that as stored).
      // The exclusive create ("wx") is the guard: the first upload wins, an existing photo is never touched.
      try { await writeFile(file, bytes, { flag: "wx", mode: 0o600 }); }
      catch (e) { if (e.code === "EEXIST") return json(res, 409, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }); throw e; }
      await writeFile(file + ".type", type);
      return json(res, 200, { Key: `${BUCKET}/${rel}`, Id: rel });
    }
    return json(res, 405, { error: "Method not allowed" });
  }

  async function serveStatic(res, pathname) {
    let file = path.join(distDir, path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ""));
    if (!file.startsWith(distDir)) return json(res, 403, { error: "No" });
    let st = await stat(file).catch(() => null);
    if (st?.isDirectory()) { file = path.join(file, "index.html"); st = await stat(file).catch(() => null); }
    if (!st && !path.extname(pathname)) { file = path.join(distDir, "index.html"); st = await stat(file).catch(() => null); }
    if (!st) return json(res, 404, { error: "Not found" });
    const hashed = pathname.startsWith("/assets/");
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "content-length": st.size, "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache" });
    createReadStream(file).pipe(res);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (url.pathname === "/health") return json(res, 200, { ok: true, product: "elk-kitchen", target: "metatron" });
      if (url.pathname.startsWith("/storage/v1/")) return await storage(req, res, url);
      if (PROXIED.some((re) => re.test(url.pathname))) return await proxy(req, res, url);
      if (url.pathname.startsWith("/api/")) return json(res, 503, { error: "Kitchen's AI chef isn't switched on in this build yet." });
      return await serveStatic(res, url.pathname);
    } catch (e) { if (!res.headersSent) json(res, 500, { error: "Kitchen hit a problem." }); else res.end(); }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const upstream = process.env.ELK_HOME_URL; if (!upstream) { console.error("Set ELK_HOME_URL (ELK Home's address, e.g. http://127.0.0.1:8080)"); process.exit(2); }
  const photosDir = (process.env.KITCHEN_PHOTOS_DIR ?? path.join(homedir(), "elk-kitchen", "photos")).replace(/^~/, homedir());
  const port = Number(process.env.PORT ?? 5280), host = process.env.HOST ?? "127.0.0.1";
  await mkdir(photosDir, { recursive: true, mode: 0o700 });
  createKitchenServer({ upstream, photosDir }).listen(port, host, () => console.log(`[elk-kitchen] http://${host}:${port}  → ELK Home ${upstream}, photos in ${photosDir}`));
}
