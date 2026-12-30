# Admin site

The operator-only maintenance site: job overviews, audit log, CSP
violations, user counts, client protocol versions and sync health, at
`https://admin.tayaway.nl`. One user
(the operator), read-only dashboards; break-glass actions are a planned
follow-up.

## Architecture

- **Separate process, separate vhost.** `backend/admin/` is a second Roda
  app (`AdminApp`) booted by `admin/falcon.rb` on :9393, running as its own
  quadlet container (`vps/quadlet/admin.container` in the private infra repo,
  same backend image, different command). It is never routed from the main
  app, so a main-app auth or routing bug can't expose an admin endpoint —
  and vice versa.
- **Server-rendered.** ERB via Roda's render plugin (escape-by-default),
  two static CSS files, one small vanilla JS file for the passkey ceremony
  and logout. No SPA, no build step, no service worker.
- **Styled by Pico.** `public/pico.classless.min.css` is the vendored
  class-less build of [Pico](https://picocss.com) (v2.1.1 — the version is
  in the file's banner comment; upgrade by re-downloading it, there is no
  package manager here on purpose). It styles bare semantic elements, so
  the templates are plain HTML — `<article>` is a card, `<nav><ul><li>` is
  the topbar and the filter rows — and it brings dark mode, form controls
  and focus rings along for free. `public/admin.css` is deliberately tiny
  on top: only the dashboard stat tiles and a few status-color utilities,
  written against Pico's own `--pico-*` custom properties so they follow
  light/dark with everything else. Reach for a `--pico-*` override before
  writing a new rule, and keep it that way — it is what makes the admin
  site cheap to maintain. It shares nothing with the main frontend's
  Tailwind design system (`DESIGN.md`), which would drag a build step in with it.
- **Pages.** `/` is the dashboard and holds counters only — jobs by
  state, users, client versions, sync clients and what they reported in the
  last day (`Admin::SyncStats`) — with the listings on their own pages
  behind the topbar nav. `/jobs?state=due|scheduled|retrying|dead` lists
  the rows behind each job counter; the states overlap exactly as the
  counters do, so a retrying job also shows up under due or scheduled
  depending on where its backoff landed. `/jobs/:id` is the full row for
  one job: payload, attempts against the retry budget, and the
  untruncated last error. `/audit?outcome=` is the audit log.
  `/csp?disposition=` lists Content-Security-Policy violations (below).
  `/security` lists the enrolled passkeys and the live admin sessions,
  marking the device and session you are on, and is where "Add passkey"
  lives — the topbar itself is only nav plus sign-out.
- **Read models only.** `Admin::Stats` queries `async_jobs`,
  `audit_log_entries`, `users`, `sessions` (including
  `last_seen_client_version` — see doc/protocol-versioning.md) and
  `csp_reports`, and returns plain hashes to the templates.
- **Own auth store.** Passkey credentials and admin sessions live in a
  SQLite file (`Admin::State`, migrations in `db/admin_migrations/`,
  applied at boot), not in Postgres — see "Security layers" for why. The
  main DB connection is only ever read from.

## Security layers

| Layer                                                                           | Stops                                                                                                      |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| VPN only, checked at the edge                                                   | Everyone who isn't on the operator's VPN — the edge drops the connection before it reaches the app         |
| Separate process/vhost                                                          | Main-app vulnerabilities leaking into admin surfaces                                                       |
| Admin-local passkey login                                                       | Other devices on the VPN, and a stolen or borrowed one                                                     |
| `admin_sessions` (12 h TTL, digested tokens, `__Host-` cookie, SameSite=Strict) | Session theft/fixation, cross-site request forgery (plus the `X-CSRF-Protection` header on every mutation) |
| Read-only DB role (`ADMIN_DATABASE_URL`)                                        | Injection or logic bugs in dashboard queries — the role physically cannot write                            |

Admin auth is fully self-contained: passkeys and sessions live in the
admin's own SQLite store (`Admin::State`, `ADMIN_STATE_PATH`), never in
the main database. The RP ID is the admin host itself (`ADMIN_ORIGIN`),
not the apex — admin passkeys are separate credentials from main-app
passkeys, enrolled on the admin site. Two things follow:

- **Operator login survives main-DB incidents.** Restoring a backup,
  debugging auth corruption, or a wiped database cannot lock you out of
  the dashboard — which is exactly when you need it.
- **Main-app compromise cannot mint admin access.** A bug that lets an
  attacker register a main-app passkey gains nothing here.

Enrollment is the authorization gate (there is no email allowlist):
registration is open only while the credential store is empty — i.e.
first boot, still behind the VPN — and afterwards only from a signed-in
admin session (Security → "Add passkey"). The empty-store check re-runs
inside the insert transaction, so two racing first-boot tabs cannot both
enroll. Losing every enrolled device = stop the admin container, delete
the SQLite file on the admin volume with its `-wal` and `-shm` files,
start it and enroll again; the store holds only auth material, so there is
nothing to back up. While the store is empty, any device on the
VPN can enroll the first passkey, so do it right after a rebuild.

## CSP violations

The `static` container, which serves the frontend, sends **two** policies.
The enforcing `Content-Security-Policy` is the one that blocks; alongside
it rides a `Content-Security-Policy-Report-Only` **candidate** that is one
or two tightenings ahead and blocks nothing. Both point at the main app:
`report-uri /api/csp-report` for Firefox/Safari and `report-to` — plus
the `Reporting-Endpoints` header naming the group — for Chrome. The
endpoint (`App`'s `/api/csp-report` hash_path → `CspReports::Record`) is
public and unauthenticated, because browsers post reports with no cookie,
no CSRF header and no `X-Client-Version`; it is throttled to 20/min per IP
and exempt from the protocol-version gate for the same reason.

The candidate exists because **an enforced policy cannot report on what it
permits**. Reports from it can tell you a directive is too strict; nothing
in them can tell you a directive could be stricter. So every tightening is
staged: put it in the Report-Only policy first, watch the `report` bucket,
and promote it into the enforced policy only once it stays empty. The
candidate reports to `?d=report` so a browser that omits `disposition`
from its payload still lands in the right bucket.

Reports are aggregated into `csp_reports`, one row per distinct
`(disposition, directive, blocked_uri, document_uri)` with a count, a
first/last-seen stamp and a sample of the latest hit. Nothing is stored
verbatim — blocked URLs collapse to an origin, document URLs to a path
with record ids folded to `:id` (query strings can carry invite tokens),
free text is truncated — and the key space is capped, since every value
arrives from an unauthenticated POST. Browser-extension schemes are
dropped on ingest: they are the biggest source of false positives and
there is nothing to fix in response. Rows expire 30 days after their last
hit (`Maintenance::PruneExpired`).

Which bucket a row is in decides what it means, and they read in opposite
directions:

- **`enforce`** — the browser **blocked** this. Either an attack the
  policy stopped, or one of ours that needs the policy widened. Fix the
  code, or add the origin to the directive in both policies of
  `containers/Caddyfile.static`. Make the same change in
  `containers/Caddyfile`, the copy for the local container stack and CI's
  containerised e2e run.
- **`report`** — the candidate policy **would have** blocked it. This is
  the tightening that isn't ready. Fix the cause, or drop that directive
  from the candidate and note why.

Two tightenings are in flight in the candidate policy:

- **`style-src` without `'unsafe-inline'`.** The static `style=`
  attributes it existed for are gone; `:style` bindings and Leaflet both
  go through the CSSOM, which CSP doesn't police. Expected to stay quiet.
- **`require-trusted-types-for 'script'`.** Closes the DOM-XSS sinks
  outright, and nothing in the frontend uses `v-html`. Expected to
  report: Leaflet assigns `innerHTML` at module load (its `inlineSvg`
  feature detection, no `try`/`catch`), so enforcing this today would
  reject `StaticMap`'s dynamic import and the event map would never
  appear. Promoting it needs a Trusted Types policy shim first.

Promote each by editing the enforced policy line, in both Caddyfiles, once
its bucket has stayed quiet for a week or two. `script-src` has never had an
`'unsafe-inline'` escape hatch and must not grow one.

## Configuration

| Var                  | Where                         | Purpose                                                                                      |
| -------------------- | ----------------------------- | -------------------------------------------------------------------------------------------- |
| `ADMIN_ORIGIN`       | quadlet                       | Origin the operator's browser uses (`https://admin.tayaway.nl`) — WebAuthn RP ID is its host |
| `ADMIN_STATE_PATH`   | quadlet                       | SQLite file for admin credentials/sessions, on the `tayaway-admin` volume                    |
| `ADMIN_DATABASE_URL` | `.env.production.yaml` (sops) | Read-only role for dashboard queries; falls back to `DATABASE_URL` when unset                |
| `ADMIN_FALCON_URL`   | quadlet                       | Bind URL; `http://0.0.0.0:9393` in the container                                             |

## VPN access

The edge checks that the visitor's address is on the operator's VPN, the
tailnet (`vps/host/admin.caddy`, private infra repo). Devices on it find
the server through the VPN's own DNS (`tailnet/` in the same repo).

If the connection is dropped, check that the device is connected to the
VPN and uses its DNS. If it happens to every device, check that the server
joined with `mise run vps:join` in `tailnet/`, as the edge needs the flags
that sets to see who is visiting.

Losing a device = remove it from the VPN. The site can't revoke a single
passkey, but without the VPN there is nothing to use it on.

## Read-only DB role

On the box (`sudo podman exec -it db psql -U tayaway tayaway`):

```sql
CREATE ROLE tayaway_admin_ro LOGIN PASSWORD '<generate>';
GRANT CONNECT ON DATABASE tayaway TO tayaway_admin_ro;
GRANT USAGE ON SCHEMA public TO tayaway_admin_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO tayaway_admin_ro;
-- Future tables created by migrations (which run as tayaway) inherit SELECT:
ALTER DEFAULT PRIVILEGES FOR ROLE tayaway IN SCHEMA public
  GRANT SELECT ON TABLES TO tayaway_admin_ro;
```

Then add `ADMIN_DATABASE_URL=postgres://tayaway_admin_ro:<pw>@db:5432/tayaway`
to `.env.production.yaml` (sops). Note the fallback: while unset, dashboards
run on the main (writable) role — functional, just without this layer.

Auth flows never touch the main database: credentials, sessions, and
sign-count bumps all live in the admin's own SQLite store.

## Setting it up from scratch

The site has been live since July 2026; this is for rebuilding it.

1. Bring up the server and then the VPN, as the private infra repo
   describes (`vps/README.md`, then "Rebuilding on a new VPS" in
   `tailnet/README.md`). That includes the public DNS records.
2. Check that the VPN address of the server is still the one in
   `tailnet/config/extra-records.json` and `vps/host/admin.caddy`, as a
   new VPN hands them out again. When it isn't, update both, then run
   `mise run provision` in `tailnet/` and `mise run vm:provision …` in
   `vps/`.
3. Unless the database was restored from a backup, create the read-only
   role (above), with the password that `ADMIN_DATABASE_URL` already has
   in the sops env.
4. Check that a device that isn't on the VPN has its connection dropped.
5. Deploy (`mise run deploy …` in `vps/`), which starts the admin
   container. Its SQLite store migrates itself at boot.
6. Enroll a passkey right away: `https://admin.tayaway.nl` leads to
   `/enroll`. Then sign in with it, and add further devices from
   `/security`.

From outside the server, the site can only be reached over the VPN. There,
enrollment is open until the first passkey exists.

## Development

```sh
mise run dev                      # starts it with the other dev servers
mise run '//backend:admin:dev'    # or on its own, on http://localhost:9393
```

No configuration needed: `ADMIN_ORIGIN` defaults to
`http://localhost:9393` (localhost is a WebAuthn secure-context
exception, so plain http works) and the store defaults to
`tmp/admin_state.development.db`. First visit redirects to `/enroll` —
enroll a passkey right there; it is independent of any main-app passkey.
No VPN locally — that layer exists only at the production edge. To
start over, delete the `tmp/admin_state.development.db*` files.

Specs live in `spec/admin/` (request specs against `AdminApp`) and
`spec/services/admin/`.
