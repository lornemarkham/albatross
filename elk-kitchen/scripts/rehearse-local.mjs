// Rehearse the private Metatron build on throwaway data: a new ELK Home (own PostgreSQL, synthetic people), Kitchen's
// SQL applied to it, Kitchen built for it and served by scripts/serve-local.mjs. The household's real database is not touched.
//   node --import ./tests/resolve-ts.mjs scripts/rehearse-local.mjs        (Ctrl-C to stop and delete everything)
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createKitchenServer } from "./serve-local.mjs";

const HOME_SRC = process.env.ELK_HOME_SRC ?? path.join(homedir(), "lodge-tmp/elk-home");
const KITCHEN = process.cwd();
process.chdir(HOME_SRC);
const { startHome, PASSWORDS } = await import(path.join(HOME_SRC, "tests/home-harness.ts"));
const h = await startHome();
process.chdir(KITCHEN);
for (const f of ["kitchen.sql"]) await h.admin(readFileSync(path.join(KITCHEN, "supabase", f), "utf8"));
await h.signedIn("alice");   // creates the synthetic family members

const build = spawnSync("npm", ["run", "build"], { cwd: KITCHEN, stdio: "inherit", env: { ...process.env, VITE_ELK_LOCAL: "1", VITE_SUPABASE_ANON_KEY: h.anonKey } });
if (build.status !== 0) { await h.stop(); process.exit(1); }

const photosDir = mkdtempSync(path.join(tmpdir(), "kitchen-rehearsal-photos-"));
const port = Number(process.env.PORT ?? 5281);
const srv = createKitchenServer({ upstream: h.url, photosDir });
srv.listen(port, "127.0.0.1", () => console.log(`READY http://127.0.0.1:${port}  sign in as alice / ${PASSWORDS.alice}  (throwaway ELK Home at ${h.url})`));
const stop = async () => { srv.close(); await h.stop(); rmSync(photosDir, { recursive: true, force: true }); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
