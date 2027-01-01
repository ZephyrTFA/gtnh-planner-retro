# Community plan hub

The community hub lets players share factory plans, browse and preview what
others built, vote, and open any shared plan directly in the editor.

## Architecture

- **Frontend**: `/community` (browser) and the Share button in the editor.
- **API**: Cloudflare Worker routes under `/api/community/plans/*` in
  `worker/community.ts`. All validation, stat derivation, vote deduplication,
  and rate limiting happen there.
- **Storage**: the separate Cloudflare D1 database `gtnh-planner-community`,
  bound as `COMMUNITY_DB`. The planner D1 database keeps accounts and sessions;
  R2 stores community plan JSON.
- **Identity**: hosted username/password sessions. Anonymous votes and rate
  limits key on `sha256(device id + client IP)`; raw IPs are never stored.
- **Trust model**: the server re-validates every uploaded plan against
  `factoryProjectSchema` and recomputes all stat-card numbers (power, machine
  count, highest tier, needs/outputs) with the real solver — clients cannot
  fabricate stats.

## Setup

1. Create a D1 database named `gtnh-planner-community`.
2. Apply `migrations/community/0001_community.sql` with
   `npx wrangler d1 execute gtnh-planner-community --remote --file migrations/community/0001_community.sql`.
3. Bind that database as `COMMUNITY_DB` in `wrangler.jsonc` and add the community
   rate-limit bindings.
4. Keep `ONLINE_FEATURES` false until the hub UI and routes have been verified;
   set it to true when enabling the hub.

The planner's existing `DB` and `PLANS` bindings remain unchanged. Community
routes reuse the hosted account sessions rather than creating a second login system.

## Behavior notes

- Uploads: max 3 MB JSON, name ≤ 80 chars, description ≤ 2000 chars,
  10 uploads per hour per actor. Empty plans are rejected.
- Votes: one per plan per actor; re-sending the same vote retracts it.
  Counters are recomputed from the votes table on every vote, so they
  self-heal under races.
- Views: counted when a plan's preview/detail is opened, not per list render.
- Downloads: counted via the download endpoint (JSON download and
  "Open in editor" both use it).
- Thumbnails: JPEG data URLs (≤ 400 KB) captured client-side from the canvas
  at share time and stored inline in the row; the capture shrinks itself until
  it fits. Cards without a photo fall back to the plan's top output sprite.
- Accounts: the hosted username + password system in the planner D1 database.
  Sharing requires an account; posts carry `author_id`/`author_name`, and only
  the signed-in owner can update ("Post as → Update …" in the share dialog).
  The owner or an admin can take down a post. Votes remain anonymous (IP+device hash).
- Moderation: set `COMMUNITY_ADMIN_TOKEN` and send it as the `x-admin-token`
  header on `DELETE /api/community/plans/<id>` to take down any post, or
  delete rows directly in the D1 dashboard.
