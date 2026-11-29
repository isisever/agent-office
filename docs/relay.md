# Deploying the push relay

The relay is a Cloudflare Worker in `relay/`. You deploy it once with your own Cloudflare and Apple accounts.
Agent Office never receives your Apple key; only the Worker holds it.

## Prerequisites
- A Cloudflare account (the free plan is enough).
- An APNs auth key (`.p8`) from the Apple Developer portal, its Key ID, your Team ID, and the app bundle id.
- Node.js 18 or newer.

## Steps
Run these from the `relay/` folder.

1. `npx wrangler login`
2. `npx wrangler kv namespace create PUSH_KV`
   Copy the printed `id` into `relay/wrangler.toml` (replace `REPLACE_WITH_KV_NAMESPACE_ID`).
3. Set the secrets (each command prompts for the value):
   - `npx wrangler secret put APNS_KEY_P8` (paste the full contents of the `.p8` file)
   - `npx wrangler secret put APNS_KEY_ID`
   - `npx wrangler secret put APNS_TEAM_ID`
   - `npx wrangler secret put APNS_TOPIC` (the app bundle id)
4. `npx wrangler deploy`
5. Copy the printed `https://...workers.dev` URL into Agent Office settings as `pushRelayUrl`.
   Push stays off while `pushRelayUrl` is empty.

## How it works
- The Mac calls `POST /v1/register` with the phone's APNs token and gets a `pushId` and `pushSecret`.
- On a new wait, the Mac calls `POST /v1/notify` with the secret as a bearer token. The relay signs an ES256 JWT (cached about 50 minutes) and sends to APNs: `api.sandbox.push.apple.com` for `sandbox` registrations, `api.push.apple.com` for `production`.
- `DELETE /v1/register` removes a registration. APNs 410 or `BadDeviceToken` removes it automatically.
- Limits: 30 notifications per minute per `pushId`, 4 KB request bodies. Only a SHA-256 hash of each secret is stored. Tokens, secrets and message bodies are never logged.

## Testing locally
`cd relay && node --test test/` (uses a throwaway key; contacts nothing).

## Direct mode (no relay)
If you have your own Apple Developer APNs key, the Mac can push straight to Apple and the relay is not needed.
1. In the Apple Developer portal create an APNs key (Keys, Apple Push Notifications service) and download the `.p8` file. Note its Key ID and your Team ID.
2. In Agent Office, Phones section: enter Key ID and Team ID, optionally the topic (default `com.savasisisever.agentoffice.remote`, the iOS bundle id), then press "Choose .p8 file".
3. Direct mode is on as soon as a key is set and both ids are valid; it takes precedence over `pushRelayUrl`. "Remove key" turns it off (the relay is used again if its URL is set).

How it works: the Mac signs an ES256 provider JWT (cached about 50 minutes) and POSTs over HTTP/2 to `api.sandbox.push.apple.com` or `api.push.apple.com` (by the phone's `env`), with the same payload as the relay. APNs 410, `BadDeviceToken` or `Unregistered` drops the phone's registration (the phone's next `push-token` registers again); other errors skip that push. Rate limits (1 push per project per 60 s), the foreground rule and the per-phone switch are the same as in relay mode.

Key handling: the `.p8` is read by the main process, checked to be an EC P-256 key and stored only encrypted with Electron safeStorage (`userData/apns-key`). If no keychain is available the key is refused, never stored in plaintext. It is not in `state.json`, not logged, and never sent to the renderer, which only sees "Key set: yes/no". Key ID, Team ID and topic are plain settings. After switching mode, a phone registered in the other mode gets no push until its next `push-token` re-registers it.
