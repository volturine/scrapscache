# Self-hosting

Run Scraps Cache as a Node service with sqld (libSQL) for the encrypted sync
relay and operational state. This guide covers Docker production deployment and
configuration.

## Requirements

- Docker Engine with Compose v2
- For public deployments: a reverse proxy or tunnel that terminates TLS

## Production (recommended)

Pull the multi-architecture image from GitHub Container Registry:

```sh
cp docker/.env.example docker/.env
```

Edit `docker/.env` at minimum:

| Variable                  | Guidance                                                                          |
| ------------------------- | --------------------------------------------------------------------------------- |
| `SCRAPSCACHE_IMAGE`       | Pin a release, e.g. `ghcr.io/volturine/scrapscache:1.2.3`, or an immutable digest |
| `SCRAPSCACHE_ORIGIN`      | Exact public origin, e.g. `https://scrapscache.com`                               |
| `SCRAPSCACHE_PORT`        | Host port (default `3000`)                                                        |
| `SCRAPSCACHE_TICK_SECRET` | Generate with `openssl rand -hex 32`; used to protect the cron endpoint           |

Optionally set `SCRAPSCACHE_ADMIN_TOKEN` (long random secret, e.g.
`openssl rand -hex 32`) to enable `/metrics` and the admin API; leaving it unset
disables them entirely.

```sh
docker compose --project-directory . -f docker/compose.yaml --env-file docker/.env pull
docker compose --project-directory . -f docker/compose.yaml --env-file docker/.env up -d
docker compose --project-directory . -f docker/compose.yaml --env-file docker/.env ps
```

Scraps Cache listens on container port **3000**, published on `127.0.0.1` by
default (`SCRAPSCACHE_BIND` to override). The production template:

- Runs with a read-only application filesystem
- Runs physically separate sqld services and named volumes for relay and ops state
- Runs sqld without authentication, reachable only by the app on the internal
  Compose network and from the host on `127.0.0.1` (for backups and inspection).
  The template has no setting that publishes sqld further; never forward those
  ports off the host
- Trusts `X-Forwarded-For` for client addresses, because the loopback-only port
  means every request reaches the app through something on the host (see
  [client address](#reverse-proxy-and-tls) below)

### Build locally instead of pulling

```sh
docker build -f docker/Dockerfile -t scrapscache:local .
```

Set `SCRAPSCACHE_IMAGE=scrapscache:local` in `docker/.env`, then use the same
Compose commands as above. Prefer a pinned GHCR image for real deployments.

### Updating sync clients and recovering a release

The app, relay, and MCP server use sync protocol v3. Update the relay and MCP
server together, and reload browser clients; older clients are refused by the
delta endpoint until they update. A newer client pointed at an older relay keeps its pending
changes locally until the relay is updated.

Once v3 clients have written records, do not deploy an earlier app, relay, or MCP
image against those records. Recovery builds must retain the delta endpoint,
its version gate, the body-document reader/writer, and the rule that an
attachment is uploaded with the note that lists it. Fix forward or revert
unrelated changes selectively. The old endpoint would allow older clients to
misread replacement bodies and discard edits; the ciphertext-only relay cannot
convert their contents. Keep the stored ciphertext and volumes intact.

## Preview a pull-request image

CI publishes each same-repo PR as `dev-<n>` / `dev-sha-<commit>` (amd64 only).
Run that image beside production with a separate Compose project and port:

```sh
cp docker/.env.dev.example docker/.env.dev
# Set SCRAPSCACHE_IMAGE=ghcr.io/volturine/scrapscache:dev-<pr>
docker compose --project-directory . -f docker/compose.dev.yaml --env-file docker/.env.dev pull
docker compose --project-directory . -f docker/compose.dev.yaml --env-file docker/.env.dev up -d
```

Defaults: host port **3000**, project name `scrapscache-dev`, isolated volumes.
Change the tag in `.env.dev` and run `pull` + `up -d` again to switch PRs.
Do not point this stack at the production volumes or admin token.

## Tailscale Serve

Optional overlay: `docker/compose.tailscale.yaml`. A sidecar joins your tailnet
as `TS_HOSTNAME` and [Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)
terminates HTTPS with a MagicDNS certificate, proxying to the `app` container.
No public ports or extra reverse proxy.

In the Tailscale admin console:

1. Enable **MagicDNS** and **HTTPS Certificates** (DNS page).
2. Create an [auth key](https://login.tailscale.com/admin/settings/keys) or
   [OAuth client](https://login.tailscale.com/admin/settings/oauth) (`auth_keys`
   write). OAuth nodes need a tag in ACLs and
   `TS_EXTRA_ARGS=--advertise-tags=tag:container`. Append `?ephemeral=false` to
   an OAuth secret so the machine survives restarts.
3. Do **not** enable Funnel. Serve is tailnet-only.

Set in `docker/.env`:

```sh
TS_HOSTNAME=scrapscache
TS_AUTHKEY=tskey-auth-…   # or tskey-client-…?ephemeral=false
SCRAPSCACHE_ORIGIN=https://scrapscache.your-tailnet.ts.net
```

```sh
docker compose --project-directory . \
  -f docker/compose.yaml -f docker/compose.tailscale.yaml --env-file docker/.env \
  up -d
docker compose --project-directory . \
  -f docker/compose.yaml -f docker/compose.tailscale.yaml --env-file docker/.env \
  exec tailscale tailscale serve status
```

The app is then `https://scrapscache.your-tailnet.ts.net` from any device on the
tailnet. The first HTTPS request can take a few seconds while the certificate is
issued. The host port stays published on loopback for local health checks; use
the `*.ts.net` origin in the browser.

The sidecar uses userspace networking (works on Docker Desktop / macOS) and
persists identity in the `tailscale-state` volume. Serve config lives in
`docker/tailscale/serve.json` (`${TS_CERT_DOMAIN}` is substituted at runtime).
Mount that path as a **directory**, not a single file.

Same overlay works with `docker/compose.dev.yaml` for PR previews. Give that
stack its own hostname (`dev-scrapscache` in `docker/.env.dev.example`) and auth key so it
cannot collide with production.

## Reverse proxy and TLS

Terminate HTTPS at your proxy (Caddy, nginx, Traefik, etc.) and proxy to
`http://127.0.0.1:${SCRAPSCACHE_PORT}`.

1. Set `SCRAPSCACHE_ORIGIN` to the **exact** external HTTPS origin (scheme + host,
   no trailing path).
2. Set HSTS on the proxy only after HTTPS works end-to-end.
3. Client address for rate limits. Compose defaults to
   `SCRAPSCACHE_ADDRESS_HEADER=x-forwarded-for` with `SCRAPSCACHE_XFF_DEPTH=1`:
   the app port is published on loopback only, so a request can arrive only
   through a reverse proxy, Cloudflare Tunnel or the Tailscale Serve sidecar,
   all of which set `X-Forwarded-For`. Without it, every visitor would share the
   proxy's single rate-limit bucket.
   - **One trusted proxy** (the default): configure the proxy to **replace** (not
     append untrusted) `X-Forwarded-For`.
   - **Direct** exposure (`SCRAPSCACHE_BIND=0.0.0.0`, no proxy): set
     `SCRAPSCACHE_ADDRESS_HEADER=` to an empty value. A directly connected client
     can write its own `X-Forwarded-For`, so trusting it would let one client
     spread its requests over as many rate-limit buckets as it likes.
   - Increase depth only for a known multi-proxy chain.
4. Request URLs are built as `https://` plus the `Host` header. If the proxy
   rewrites `Host` (nginx does unless told `proxy_set_header Host $host`), set
   `SCRAPSCACHE_HOST_HEADER=x-forwarded-host` and
   `SCRAPSCACHE_PROTOCOL_HEADER=x-forwarded-proto`, and have the proxy set both.

### Cloudflare Tunnel

Run `cloudflared` on the host with the tunnel service pointing at
`http://localhost:3000`. The Compose port binds to loopback by default, so the
origin is reachable only through the tunnel — do not change `SCRAPSCACHE_BIND`
without another trusted path in front. Set `SCRAPSCACHE_ORIGIN` to the exact
`https://<tunnel-hostname>` origin and apply the one-trusted-proxy
client-address settings above so rate limits see real client IPs.

## Environment reference

### Application / Node

| Variable                                   |                        Default | Purpose                                                                                                                 |
| ------------------------------------------ | -----------------------------: | ----------------------------------------------------------------------------------------------------------------------- |
| `SCRAPSCACHE_RELAY_DB_URL`                 |        `http://127.0.0.1:8080` | libSQL URL for relay (accounts, envelopes, note history, quotas)                                                        |
| `SCRAPSCACHE_OPS_DB_URL`                   |        `http://127.0.0.1:8081` | libSQL URL for operational state (rate limits, auth, pairing, push, VAPID)                                              |
| `SCRAPSCACHE_TICK_SECRET`                  |                       required | Shared secret protecting the `/api/cron/tick` endpoint                                                                  |
| `SCRAPSCACHE_SYNC_MAX_ACCOUNT_BYTES`       |                    `100000000` | Relay storage quota per account (100 MB), older note versions included; same default on Workers                         |
| `SCRAPSCACHE_REMINDER_MAX_ACCOUNT_BYTES`   |                     `10000000` | Reminder receipt storage per account (10 MB), apart from the note quota; about one small row per note with reminders    |
| `SCRAPSCACHE_HISTORY_VERSIONS`             |                           `14` | Encrypted versions kept per synced record for note history (1–40); older ones roll off                                  |
| `SCRAPSCACHE_SYNC_MAX_CONCURRENT_REQUESTS` |                            `8` | Max sync requests in flight. Counted per process, so it is a real ceiling on Node and only a per-isolate one on Workers |
| `SCRAPSCACHE_ADMIN_TOKEN`                  |                          unset | Enables and protects metrics, JSON status, and retention; unset disables them                                           |
| `SCRAPSCACHE_ADMIN_ORIGIN`                 |                          unset | Separate origin, e.g. `https://admin.notes.example`, that alone serves `/admin/`, `/api/admin/*` and `/metrics`         |
| `SCRAPSCACHE_ACCESS_TEAM_DOMAIN`           |                          unset | Cloudflare Access team domain (`<team>.cloudflareaccess.com`) in front of the admin routes                              |
| `SCRAPSCACHE_ACCESS_AUD`                   |                          unset | Audience tag of that Access application; with the team domain, a request Access signed needs no admin token             |
| `SCRAPSCACHE_RETENTION_INACTIVE_DAYS`      |                            `0` | Delete accounts with no authenticated activity for this many days; `0` disables                                         |
| `SCRAPSCACHE_VAPID_PUBLIC_KEY`             |                 auto-generated | Optional stable Web Push VAPID public key                                                                               |
| `SCRAPSCACHE_VAPID_PRIVATE_KEY`            |                 auto-generated | Optional stable Web Push VAPID private key                                                                              |
| `SCRAPSCACHE_VAPID_SUBJECT`                | `mailto:scrapscache@localhost` | Contact URI for VAPID (`mailto:` or `https:`)                                                                           |
| `SCRAPSCACHE_ALLOW_INDEXING`               |                          unset | `true` serves a crawlable `robots.txt`; anything else disallows all crawling                                            |
| `SCRAPSCACHE_APNS_KEY`                     |                          unset | Apple push key (`.p8` contents) for an iPhone app of your own; set with the three below                                 |
| `SCRAPSCACHE_APNS_KEY_ID`                  |                          unset | Key ID of that Apple push key                                                                                           |
| `SCRAPSCACHE_APNS_TEAM_ID`                 |                          unset | Apple Developer team the key belongs to                                                                                 |
| `SCRAPSCACHE_APNS_TOPICS`                  |                          unset | Comma-separated bundle ids of the apps the key may send to                                                              |
| `SCRAPSCACHE_IOS_APP_IDS`                  |                          unset | App IDs (`TEAMID.bundle.id`, comma-separated) of your own iPhone app builds whose links to this server open in the app  |
| `SCRAPSCACHE_BILLING_PLANS`                |                          unset | Storage plans on sale, as JSON: `[{"id":"plus","name":"Plus","bytes":5000000000}]`. Unset or `[]` sells nothing         |
| `SCRAPSCACHE_BILLING_GRACE_DAYS`           |                            `7` | Days a plan's storage stays after its paid period ends without a renewal                                                |
| `SCRAPSCACHE_STRIPE_SECRET_KEY`            |                          unset | Stripe API key for web checkout; set with the webhook secret                                                            |
| `SCRAPSCACHE_STRIPE_WEBHOOK_SECRET`        |                          unset | Signing secret of the Stripe webhook endpoint `/api/billing/stripe/webhook`                                             |
| `SCRAPSCACHE_STRIPE_CHECKOUT_PARAMS`       |                          unset | Extra Checkout Session parameters, URL-encoded, e.g. `managed_payments[enabled]=true`                                   |
| `SCRAPSCACHE_SELLER`                       |                          unset | Who sells the plans, shown in the Terms: name, address, register and VAT numbers, separated by `\|`                     |
| `PUBLIC_TURNSTILE_ORIGIN`                  |                          unset | Separate origin that serves the Turnstile widget, e.g. `https://verify.example.com`; never the app's own                |
| `TURNSTILE_SITEKEY`                        |                          unset | Cloudflare Turnstile sitekey, used only by the challenge page                                                           |
| `TURNSTILE_SECRET`                         |                          unset | Turnstile secret used for server-side siteverify                                                                        |
| `TURNSTILE_HOSTNAMES`                      |                          unset | Hostname(s) of the challenge origin, which siteverify must report                                                       |
| `ADDRESS_HEADER` / `XFF_DEPTH`             |                   direct / `1` | Trusted proxy client-address configuration (Compose defaults to `x-forwarded-for`)                                      |
| `HOST_HEADER` / `PROTOCOL_HEADER`          |               `Host` / `https` | Headers a trusted proxy uses to pass the original host and scheme                                                       |

Compose maps `SCRAPSCACHE_ADDRESS_HEADER` → `ADDRESS_HEADER`,
`SCRAPSCACHE_XFF_DEPTH` → `XFF_DEPTH`, `SCRAPSCACHE_HOST_HEADER` → `HOST_HEADER`
and `SCRAPSCACHE_PROTOCOL_HEADER` → `PROTOCOL_HEADER`.

Turnstile is off when all four `TURNSTILE` variables are unset. Setting any of
them turns it on for account registration, and registration then fails closed
until all four are set. Use your own Turnstile widget. The iPhone app asks its
server for the challenge origin (`GET /api/sync/register`), but it can frame
only the hosted service's challenge pages, so it cannot start sync with a
self-hosted server that turns Turnstile on: leave Turnstile off on a server the
app should use, or start sync from a browser and pair the phone.

The widget never runs on the app's own origin. Turnstile's script is third-party
code, and anything running on the app's origin can read the sync keys and
decrypted notes. Instead, point a second hostname at the same server and set it as
`PUBLIC_TURNSTILE_ORIGIN`: on that hostname the server renders only `/turnstile`,
which the app frames and which passes back nothing but a token. Static files are
still served there, but no app page is, so the app never runs on that origin. Registration fails
closed if the challenge origin is the app's own origin.

Provide both VAPID key variables or neither. When omitted, Scraps Cache generates a
pair once and persists it in the ops database. Changing the pair causes
browsers to replace their subscription the next time Scraps Cache opens.

If you lose the ops database without setting `SCRAPSCACHE_VAPID_PRIVATE_KEY`,
a new key is generated and existing push subscriptions are rejected by the Web
Push spec — devices must re-register (the server logs a warning when this
happens). To keep subscriptions working across restores, set both VAPID env
variables explicitly.

The four `SCRAPSCACHE_APNS_*` variables send reminder pushes to an iPhone app
through Apple's push service, and only the team that signs an app can make the
key for it. The App Store app is signed by the hosted service, so a self-hosted
relay leaves them unset: the app then shows the reminders it has synced by
itself, and one set on another device appears when the app is next opened. Set
them only if you build and sign the app yourself.

### Docker Compose helpers

| Variable                      |                 Default | Purpose                                                       |
| ----------------------------- | ----------------------: | ------------------------------------------------------------- |
| `SCRAPSCACHE_BIND`            |             `127.0.0.1` | Host interface the port publishes to                          |
| `SCRAPSCACHE_PORT`            |                  `3000` | Host port published by Compose (loopback by default)          |
| `SCRAPSCACHE_IMAGE`           |         required (prod) | Pinned image tag or digest                                    |
| `SCRAPSCACHE_ORIGIN`          | `http://localhost:3000` | Exact public origin used by SvelteKit                         |
| `SCRAPSCACHE_BODY_SIZE_LIMIT` |                   `18M` | Node adapter request limit; must exceed the 17 MB sync cap    |
| `SCRAPSCACHE_RELAY_SQLD_PORT` |                  `8080` | Loopback port for the relay sqld HTTP interface (no auth)     |
| `SCRAPSCACHE_OPS_SQLD_PORT`   |                  `8081` | Loopback port for the ops sqld HTTP interface (no auth)       |
| `TS_HOSTNAME`                 |           `scrapscache` | Tailnet machine name (`https://<name>.<tailnet>.ts.net`)      |
| `TS_AUTHKEY`                  |                       — | Auth key or OAuth secret; required with the Tailscale overlay |
| `TS_EXTRA_ARGS`               |                       — | Extra `tailscale up` flags (OAuth tag advertisement)          |

Inside Compose, `SCRAPSCACHE_RELAY_DB_URL` and `SCRAPSCACHE_OPS_DB_URL` are fixed
to their respective sqld services; `HOST` and `PORT` come from the image itself.
Direct `docker run` may override them.

`SCRAPSCACHE_BODY_SIZE_LIMIT` (`M` is MiB) only needs to clear the largest request
the app accepts: one sync round, capped at 17,000,000 bytes (a 16 MB encrypted
attachment plus 1 MB of JSON). `18M` is 18,874,368 bytes, so the app's own limit
decides and the adapter refuses anything far beyond it before reading it.

## Selling storage plans

A server sells nothing unless `SCRAPSCACHE_BILLING_PLANS` names a plan. Until
then the plan routes answer 404, the app shows nothing about plans, and every
synced workspace has `SCRAPSCACHE_SYNC_MAX_ACCOUNT_BYTES`.

A plan is a larger storage limit. A subscription pays for one plan and covers
the synced workspaces its buyer puts under it, as many as they like: the plan's
size is one amount for all of them together. A workspace's limit is, in this
order: the quota an operator set for it in the dashboard, what is left of its
plan's size beside the plan's other workspaces while the plan is paid up (and
for `SCRAPSCACHE_BILLING_GRACE_DAYS` after a failed renewal), the free default.
A workspace with an operator quota stands apart: it neither uses up the plan nor
is limited by it. A workspace that holds more than the plan has room for cannot
join it. When a plan is full, a workspace's older note versions give way to its
live records, as they do at the free limit, whichever workspace filled the plan.
Two workspaces that upload at the same moment can pass a plan's size by one
sync round between them.
The relay learns nothing about the buyer: it keeps the subscription's id at the
store, the plan, the paid-through date and which workspaces it covers.

| Endpoint                                | Auth                | Purpose                                                   |
| --------------------------------------- | ------------------- | --------------------------------------------------------- |
| `GET /api/billing`                      | none, or sync token | The plans and their web prices; the caller's subscription |
| `POST /api/billing/checkout`            | sync token          | Start a web checkout; answers with the provider's page    |
| `POST /api/billing/portal`              | sync token          | Open the provider's page to change or cancel              |
| `POST /api/billing/cover`               | sync token          | Put a workspace under another workspace's plan            |
| `POST /api/billing/apple/transactions`  | sync token          | Hand over an App Store purchase for verification          |
| `POST /api/billing/apple/notifications` | Apple's signature   | App Store Server Notifications, version 2                 |
| `POST /api/billing/stripe/webhook`      | Stripe's signature  | Stripe events                                             |
| `POST /api/billing/withdraw`            | sync token          | Withdraw from a web purchase made in the last 14 days     |

**Web checkout (Stripe).** The buyer pays on Stripe's hosted page and manages
the subscription in Stripe's customer portal; no Stripe script runs on the app's
origin. `npm run billing:stripe -- --origin https://notes.example` reads
`scripts/billing-plans.json` and makes the product, its prices, the webhook
endpoint and the portal settings (it only reports until you add `--apply`), then
prints the settings to make. The server finds a plan's prices by the lookup key
`scrapscache-<plan>-<month|year>` and ties a subscription to a plan by the price's
metadata `scrapscache_plan`. Give the server a restricted key: Prices read
(Stripe lists it under Plans), Checkout Sessions write, Customer portal write,
Subscriptions write, PaymentIntents read and Refunds write. Stripe is told a
random name for each checkout, never the workspace's ID.

For 14 days after a web purchase the plan screen offers "Withdraw from the
contract here", as EU consumer law asks of an online seller. Confirming it
refunds every payment of the subscription in full and ends it at once
(`POST /api/billing/withdraw`). What the server could not do is left to you:
the buyer is still told the withdrawal was received, and the log names the
subscription under one of `billing_withdrawal_not_carried_out` (Stripe refused
the server), `billing_withdrawal_not_ended` (refunded, still running),
`billing_withdrawal_payment_pending` (a bank debit that had not arrived yet)
or `billing_withdrawal_repeated`. The last is a workspace's second withdrawal:
only the first is carried out at once, so that buying and withdrawing over and
over is not a way to free storage. End and refund these in Stripe by hand. Switch on Stripe's email for refunds so the buyer gets
the confirmation in writing.

Who sells, and who owes the tax, is yours to decide, and it is the one choice
to settle before selling:

- **Stripe sells for you** (merchant of record, Stripe Managed Payments). Stripe
  is the seller the buyer sees, works out and pays the VAT of each country, and
  sends the invoices. Activate it in the Stripe dashboard and set
  `SCRAPSCACHE_STRIPE_CHECKOUT_PARAMS` to `managed_payments[enabled]=true`. The
  product needs an eligible tax code, which `stripeTaxCode` in
  `scripts/billing-plans.json` gives it. It cannot be combined with
  `automatic_tax`, `tax_id_collection` or `custom_text[submit]`.
- **You sell.** The VAT of the buyer's country is yours to charge and report.
  Stripe Tax can work it out: `automatic_tax[enabled]=true`.

To have the buyer tick that they accept the terms, set your terms' address in
Stripe's public details and add `consent_collection[terms_of_service]=required`.
Several parameters are joined with `&`.

Set `SCRAPSCACHE_SELLER` to who sells: name, address, register number and VAT
number, separated by `|`. The Terms of Service show it, as the law of most
countries asks of a seller.

**App Store.** An iPhone app of your own sells through the App Store, and only
when it syncs with the server it was built for. The server takes purchases from
the apps named in `SCRAPSCACHE_IOS_APP_IDS` and verifies Apple's signature on
each itself, so it needs no Apple key. Products are named
`<bundle id>.<plan>.<month|year>`; `npm run ios:subscriptions -- --app <bundle id>
--origin https://notes.example` makes them and points the app's App Store Server
Notifications (version 2) at the server.

A workspace leaves a subscription only when it is removed from the cloud. A workspace whose plan ended keeps its cloud copy and takes no new
changes while it is over the free limit. When you refund a web payment, cancel
the subscription in Stripe as well: a refund or a dispute alone does not end it.
App Store sandbox purchases, which TestFlight builds make without charge, are
accepted so that App Review can buy; keep TestFlight to testers you trust.

Changing a plan's `bytes` reaches the subscriptions already sold within the hour.
Removing a plan from the setting, or every plan, only stops its sale. The
webhook, the App Store notifications, the portal and cancellation on deletion
depend on the Stripe secrets and the app IDs alone, so subscriptions sold before
go on renewing at the size they had, and their holders still see and manage
them. Keep those settings for as long as a subscription runs.

## Health, metrics, and administration

| Endpoint                    | Auth                                             | Purpose                                                   |
| --------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| `GET /health/live`          | none                                             | Process liveness                                          |
| `GET /health/ready`         | none                                             | Database readiness                                        |
| `GET /metrics`              | `Authorization: Bearer $SCRAPSCACHE_ADMIN_TOKEN` | Prometheus-style metrics                                  |
| `GET /api/admin/status`     | same bearer token                                | Anonymous JSON: storage, users, activity, retention       |
| `GET /api/admin/telemetry`  | same bearer token                                | Request counts and operational counters since start       |
| `POST /api/admin/retention` | same bearer token                                | Run the inactive-account sweeper now                      |
| `GET /api/admin/accounts`   | same bearer token                                | Accounts with their effective limits                      |
| `PATCH /api/admin/accounts` | same bearer token                                | Set or clear one account's storage quota and request rate |
| `GET /api/admin/settings`   | same bearer token                                | Effective runtime settings, defaults, and overrides       |
| `PATCH /api/admin/settings` | same bearer token                                | Set or clear non-secret runtime overrides                 |
| `POST /api/cron/tick`       | `Authorization: Bearer $SCRAPSCACHE_TICK_SECRET` | Run scheduled tasks (cron endpoint)                       |
| `POST /api/cron/wakes`      | same bearer token                                | Deliver one account's due reminder wakes (Workers only)   |

The bearer token is one way in. Behind Cloudflare Access, set
`SCRAPSCACHE_ACCESS_TEAM_DOMAIN` and `SCRAPSCACHE_ACCESS_AUD` (the application's
audience tag, under Zero Trust → Access → Applications) and every request Access
signed for that application is admitted with no token: the server verifies the
`Cf-Access-Jwt-Assertion` header against the team's published keys, so a header
set by anyone else admits nobody. With neither the token nor Access configured,
these endpoints return 404 — the admin API is disabled.

`SCRAPSCACHE_ADMIN_ORIGIN` moves the dashboard, its API and `/metrics` to a host
of their own. No page of the app runs on that host (its root redirects to
`/admin/`; the app's static files still load there, as on every host the server
answers), and the app's own origin stops answering the admin routes, so one
Access application can cover the whole admin host. On Node the split follows the `Host` header your proxy passes on, so
it routes rather than guards: the token or Access is still what admits an
operator, and the proxy should apply Access to the admin host.

The cron endpoint (`/api/cron/tick`) runs maintenance only: the daily
retention sweep and pruning of expired sessions, rate limits, pairing codes and
old reminder wakes. Hourly is enough. Reminders never wait for it: the server
delivers each wake at its own time from an in-process timer, which it sets when
it starts, whenever a device stores its reminders or registers for push, and
after each delivery (a failed push is retried a minute later). For self-hosted
deployments, add a crontab entry:

```sh
0 * * * * curl -sf -X POST -H "Authorization: Bearer $SCRAPSCACHE_TICK_SECRET" -H "Content-Type: application/json" http://localhost:3000/api/cron/tick || echo "cron tick failed" >&2
```

The `Content-Type` header is required: SvelteKit refuses a `POST` without one,
as a possible cross-site form, unless it comes from the app's own origin.

`GET /api/admin/status` is the JSON companion to `/metrics`. It reports
ciphertext bytes and decimal GB, account totals, activity in the last 1 / 7 / 30
days, process-lifetime sync counters, and the retention policy. Counts are
aggregates only — no account IDs, ciphertext, or credentials.

The process-lifetime counters in `/metrics` and `/api/admin/status` come from
memory, which is the whole picture on a single Node process (Docker, `npm start`)
and none of it on Cloudflare Workers, where every ephemeral isolate keeps its own
copy. The Workers build counts nothing and leaves request counts to Cloudflare's
analytics for the Worker: `/metrics` omits the counter families and
`/api/admin/status` reports `activity: null`, rather than serving a partial count
that reads like a total. Storage and account gauges are database
aggregates and are correct on both.

The same data, plus per-account limits and runtime settings, is available in the
browser at `/admin/`, which asks for `SCRAPSCACHE_ADMIN_TOKEN` only when Access
has not already admitted it. The dashboard is a separate static build
(`src/admin`, built into `build/admin` by `npm run build`) that talks only to the
admin API; the Node server serves it with that build's own security headers. Runtime settings
are stored in the operational database and take effect without a redeploy. The
environment remains the deployment default; leaving a field blank in the admin
form removes its override.

The runtime form controls the default account storage quota, default syncs per
minute, concurrent sync requests, inactive-account retention, search indexing,
and the VAPID subject. Inactive-account retention is **off** when its effective
value is zero. When enabled, a daily sweep deletes every account with no
authenticated activity for that many days. Last-seen is updated on authenticated
sync and push activity, including pull-only deltas. Enable retention only after
live traffic has refreshed last-seen, or after a deliberate grace period. The
sweeper logs deleted counts, never account IDs.

```sh
curl -fsS -H "Authorization: Bearer $SCRAPSCACHE_ADMIN_TOKEN" \
  http://localhost:3000/api/admin/status
```

The environment value is the default for every account. An authenticated admin
can set a durable per-account override in bytes, or delete it to restore the
default:

One endpoint changes anything about one account. Every field is optional, and
`null` restores the shared default rather than setting zero, so there is no value
you can type that silently disables an account:

```sh
curl -fsS -X PATCH \
  -H "Authorization: Bearer $SCRAPSCACHE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"accountId\":\"$ACCOUNT_ID\",\"maxBytes\":2147483648,\"syncPerMinute\":240}" \
  "http://localhost:3000/api/admin/accounts"

# Back to the defaults.
curl -fsS -X PATCH \
  -H "Authorization: Bearer $SCRAPSCACHE_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"accountId\":\"$ACCOUNT_ID\",\"maxBytes\":null,\"syncPerMinute\":null}" \
  "http://localhost:3000/api/admin/accounts"
```

## Images and CI

[`.github/workflows/ci-cd.yaml`](../.github/workflows/ci-cd.yaml):

- Every PR: typecheck + Vitest + Node/Cloudflare builds and Worker dry-runs,
  then an `amd64` image build
  published as **`dev-<n>`** / **`dev-sha-<commit>`** (never `latest`)
- Push/merge to `master`: multi-arch (`amd64`/`arm64`) publish with **`latest`**,
  **`master`**, and **`sha-<commit>`**, plus SBOM and provenance
- Tags `v*`: semantic version tags (e.g. `v1.2.3` → `1.2.3`, `1.2`)

`latest` is only moved by successful publishes from `master`. Pull request
images use a `dev-` prefix so they cannot overwrite production tags.

Registry auth uses the repository-scoped `GITHUB_TOKEN`; no custom registry
password is required for GitHub Actions.

## Security notes for operators

See [security.md](security.md). Short version: the database holds **encrypted envelopes**, not readable notes — but you
still protect availability, auth tokens and TLS configuration carefully. Relay and ops sqld each store their data
in `/var/lib/sqld` on distinct persistent volumes. Back up the relay volume for
durable encrypted sync state. Back up ops as well unless VAPID keys are pinned
in the environment and losing sessions, pairing state, and push registrations is acceptable.
