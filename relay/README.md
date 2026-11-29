# Agent Office push relay

A small Cloudflare Worker that forwards content-free push notifications to APNs.
No build step and no npm dependencies. Deploy steps: see `docs/relay.md`.

- `POST /v1/register` `{deviceToken, env}` returns `{pushId, pushSecret}` (called by the Mac)
- `POST /v1/notify` with `Authorization: Bearer <pushSecret>` and `{pushId, title, body, threadId, data:{projectId}}`
- `DELETE /v1/register` with `Authorization: Bearer <pushSecret>` and `{pushId}`

Secrets (set with `wrangler secret put`): `APNS_KEY_P8`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC`.
KV binding: `PUSH_KV`. Tests: `node --test test/`.
