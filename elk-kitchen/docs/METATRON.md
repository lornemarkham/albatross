# ELK Kitchen on Metatron (private build)

**Status (2026-11-30, M1296):** the private target is built and verified in a real browser on a *throwaway* ELK Home.
It has **not** been pointed at the household's real ELK Home database (owner-gated; see "To go live").

One codebase, a second build target (`VITE_ELK_LOCAL=1`). No screen, route or wording differs except the sign-in page
(email + password, as ELK Home does; a house server has no email to send a link from).

## What runs
`scripts/serve-local.mjs` (Node, no dependencies) on its own port:
- serves `dist/` on the same origin as the API (no CORS, no change to ELK Home);
- proxies `/rest/v1`, `/auth/v1`, `/api/extract`, `/ai/v1` to ELK Home (`ELK_HOME_URL`);
- implements the part of Supabase Storage that Kitchen's `SharedPhotoStore` uses (bucket `kitchen-photos`): photos, voice
  notes and clips on disk in `KITCHEN_PHOTOS_DIR`; first upload wins, never overwritten or deleted; family members only
  (asked of the database via `elk_is_family_member`); same 15 MB cap and type list as `kitchen-photos.sql`.
- `/api/companion` (the AI chef) answers 503 here, so Kitchen uses its rule-based suggestions. Not yet wired to the local AI gateway.

## Try it on throwaway data
`npm run rehearse:local` starts a new ELK Home with synthetic people (alice/bob), applies `supabase/kitchen.sql`, builds, and
serves http://127.0.0.1:5281. Ctrl-C deletes everything. `npm run test:local` runs the Pantry and photo journey.

## To go live (needs Lorne)
1. Confirm `kitchen_*` tables exist in the real ELK Home database (the `elk-home` branch migrations create them); if not, apply `supabase/kitchen.sql` (additive) after a backup.
2. Move the family's recipes in with Kitchen **Backup & import** (existing data lives in the cloud project and on phones).
3. `VITE_ELK_LOCAL=1 VITE_SUPABASE_ANON_KEY=<ELK Home anon key> npm run build`, then
   `ELK_HOME_URL=http://127.0.0.1:<port> HOST=<LAN address> npm run serve:local` (a systemd unit is the next step).
