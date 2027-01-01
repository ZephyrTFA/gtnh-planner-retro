# Request, auth, plan, library and community Worker (worker/index.ts, worker/request.ts, worker/auth.ts, worker/plans.ts, worker/library.ts, worker/community.ts)

The site's server code. `index.ts` is the entry and exports the handler only (the
runtime refuses a main module with any other named export). `POST /api/request` takes the Help menu's "Send a request"
form (`src/components/RequestDialog.tsx`) and files it as an issue on the private
repository. The schema both ends share is `src/lib/requests/request-schema.ts`.
The D1-backed authentication routes are in `auth.ts`, with their schema in
`src/lib/requests/auth-schema.ts` and migration in `migrations/0001_auth.sql`.
Hosted plan routes are in `plans.ts`, with their schema in
`src/lib/requests/plan-schema.ts` and migration in `migrations/0002_plans.sql`.
Library sync routes are in `library.ts`, with schemas in `src/lib/requests/library-schema.ts` and
migration in `migrations/0003_library.sql`. Community hub routes are in `community.ts`, with schemas in
`src/lib/requests/community-schema.ts` and the separate database migration in `migrations/community/0001_community.sql`.
Tests: `worker/request.test.ts`, `worker/auth.test.ts`, `worker/plans.test.ts`, `worker/library.test.ts`, `worker/community.test.ts`,
`src/components/RequestDialog.test.tsx`, `tools/security-headers.test.mjs`.

## Only /api/* runs code

- `wrangler.jsonc` sets `assets.run_worker_first: ["/api/*"]` and nothing wider. Every
  page, script and dataset file is a static asset: free, unmetered, nothing for anyone to
  run up. Never set it to `true`, add paths, or put logic on asset paths.
- Cloudflare's docs say a request that matches no asset and is not a page navigation (a
  missing file fetched by script) may still reach the script; `wrangler dev` serves those
  from the 404 page without running it. Either way the script hands anything outside
  /api/* straight back to `env.ASSETS`; keep that branch free of work.
- Under /api/* only `POST /api/request`, the `/api/auth/*`, `/api/plans/*`, `/api/library/*` and
  `/api/community/plans/*` routes do anything; other paths answer 404, other methods 405, without touching GitHub or D1.

## Checks, cheapest first

Method, Origin (exactly `SITE_ORIGIN`; `http://localhost:*` only with `LOCAL_DEV=true`),
`Content-Type: application/json`, the body read to at most 24 KB counting bytes (the largest honest request is about 19 KB), JSON,
the schema, the per-address rate limit, Turnstile siteverify (success,
`hostname` = the origin's, `action` = `send-request`), the site-wide rate limit (after the
bot check, so junk with bad tokens cannot spend real players' allowance), and only then GitHub. Turnstile
and GitHub are never called for a request that fails an earlier check.

Registration and login use the same Origin, JSON, body-cap, schema, per-address, Turnstile, and
site-wide checks, with `register` and `login` as their respective Turnstile actions. Logout and
`GET /api/auth/me` use the session cookie and the per-address limit. D1 failures return 503
without exposing database details. Registration writes the user and session sequentially and removes
the user if the session insert fails, rather than relying on a D1 batch for the two-table write.
Database errors are logged with their message; only an actual `UNIQUE constraint failed` error
becomes `username-taken`.

Plan writes require the session cookie and validate the complete factory-project schema before
writing. D1 stores ownership, metadata, short IDs and revision rows; R2 stores each revision's
JSON under `plans/<plan-id>/<revision>`. `GET /api/plans/shared/<short-id>` is public, while the
other plan routes require their owner's session. Deletes are soft deletes. Owner-only revision
reads are `GET /api/plans/:id/revisions` (the latest 500 metadata rows) and
`GET /api/plans/:id/revisions/:revision` (the validated R2 project).

Library routes use the same plan rows and R2 revisions. `library_design_meta` stores icon, folder,
closed, favorite, order and community-link metadata; `library_folders` stores collections. The
library PUT delegates plan creation and revision writes to `handlePlans`, then stamps the metadata.
The existing browser sync engine reconciles those rows with IndexedDB, including tombstones and
later-writer-wins conflict responses.

Community routes use the separate `COMMUNITY_DB` binding (`gtnh-planner-community`) for posts, votes,
comments and events. They reuse the planner `DB` sessions for auth; `author_id` is a text reference to
the planner user, not a cross-database foreign key. Plan JSON stays in R2 under `community/<post-id>/`.
The community client uses the hosted auth endpoints whenever `HOSTED_PLANS_ENABLED` is true.

## The issue

- Title `[<Kind>] <title>`, one line, control characters gone. Labels `from-site` and
  `kind:<kind>`; GitHub's 422 for a missing label files the issue again without labels.
- The sender's details go in a code fence longer than any backtick run in them; contact
  and context are code spans in a table. A zero-width joiner after `@`, `#` and `GH-`
  keeps mentions from pinging and references from backlinking, everywhere.
- Responses are `{ ok: true }` or `{ ok: false, error: <code> }`, `no-store`, with the
  site's nosniff/no-frame headers. Never the issue URL (the repository is private), never
  the sender's text. Logs carry status codes only: no text, no addresses.

## Deploying it

- Secrets (`npx wrangler secret put <NAME>`): `GITHUB_ACCESS_TOKEN`, a fine-grained token
  with Issues read/write on `GITHUB_REPO` and nothing else; `TURNSTILE_SECRET`, the
  widget's secret key. The widget's site key is public: `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
  at build time. Without it the menu item is hidden and the CSP names no third party.
  `tools/deploy.sh` reads both halves from the maintainer's `turnstile.env`, so they
  always belong to one widget. No env file is tracked, public values included:
  `.env.production` is local and `.env.example` names the variables.
- Vars in `wrangler.jsonc`: `SITE_ORIGIN`, `GITHUB_REPO`. The Turnstile widget's allowed
  hostnames must include the site's.
- D1: `wrangler.jsonc` binds the provisioned `gtnh-planner-retro` database as `DB`. Authentication
  uses it for users and sessions; plan and library routes use it for metadata and revisions. Apply
  migrations with `npx wrangler d1 migrations apply gtnh-planner-retro --remote`. The maintainer's untracked
  `cloudflare-deploy.env` stores a scoped D1 read/write token as `D1_KEY`; use it as
  `CLOUDFLARE_API_TOKEN` for `npx wrangler d1 ...`. The separate community database is bound as
  `COMMUNITY_DB`; apply `migrations/community/0001_community.sql` with
  `npx wrangler d1 execute gtnh-planner-community --remote --file migrations/community/0001_community.sql`.
- R2: the `gtnh-planner-retro` bucket is bound as `PLANS` for plan JSON. The deploy token can
  administer R2; the D1-only token cannot.
- Labels to create on the repository first (the token cannot): `from-site`, `kind:bug`,
  `kind:feature`, `kind:recipe-data`, `kind:other`.
- Rate limits are the `ratelimits` bindings. The request form uses 3 a minute per address
  and 20 a minute for the site; authentication uses separate 10-a-minute and 60-a-minute
  allowances; plans use 20-a-minute and 120-a-minute allowances. Library sync uses separate
  120-a-minute and 600-a-minute allowances because it pushes each changed design separately. Community
  routes use separate 60-a-minute and 300-a-minute allowances. Cloudflare counts them per location,
  so they brake floods rather than count exactly.

## Running it locally

`npm run build`, then `npx wrangler dev --local --local-upstream localhost:8787` with
`--var` for `LOCAL_DEV:true`, Turnstile's test secret
(`1x0000000000000000000000000000000AA`; build with the test site key
`1x00000000000000000000AA`), a dummy `GITHUB_ACCESS_TOKEN`, and `GITHUB_API_BASE`
pointing at a local stub. Without `--local-upstream`, wrangler dev rewrites Origin to the
custom domain over http and every POST is refused as a foreign origin. `GITHUB_API_BASE`
and the test keys' canned siteverify answers are honoured only with `LOCAL_DEV`, which
production never sets. On NixOS, workerd in node_modules needs patchelf against nix glibc.
