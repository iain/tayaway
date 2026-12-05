---
name: dev-login
description: Log in to the local dev app (browser or curl) without digging the magic link out of server logs.
---

# Logging in on dev

In development the backend returns the magic login link directly in the
`POST /api/auth/login-link` response (`loginLink` field, dev only) — no need
to grep server logs. Dev servers must be running (`mise run dev`: backend
:9292, frontend :5173, served at `https://web.tayaway.localhost` through the
pitchfork proxy).

Every API request needs `X-Client-Version` (the protocol version gate, see
`doc/protocol-versioning.md`); without it the server answers 426 `Client
update required`. The commands below read the value from
`frontend/src/api/protocolVersion.ts`, so run them from the repo root.

## Browser (human or Playwright)

Enter an existing user's email on `https://web.tayaway.localhost/login` and
submit. The success box shows an **"Open login link (dev)"** link — click it
(or `browser_navigate` to its href) and you're in.

Skipping the form entirely is one curl + one navigation:

```sh
v=$(sed -n 's/^export const PROTOCOL_VERSION = //p' frontend/src/api/protocolVersion.ts)
curl -s -X POST http://localhost:9292/api/auth/login-link \
  -H 'Content-Type: application/json' -H 'X-CSRF-Protection: 1' \
  -H "X-Client-Version: $v" \
  -d '{"email":"test@example.com"}' | jq -r .loginLink
```

Navigate the browser to the returned URL (built from the backend's
`FRONTEND_URL`, e.g. `https://web.tayaway.localhost/auth/verify?token=…`),
then click the **"Log in"** confirmation button
(`data-testid="confirm-login"`) — the verify page doesn't auto-submit, so
email scanners can't consume the single-use token.

## API-only session (curl)

```sh
v=$(sed -n 's/^export const PROTOCOL_VERSION = //p' frontend/src/api/protocolVersion.ts)
link=$(curl -s -X POST http://localhost:9292/api/auth/login-link \
  -H 'Content-Type: application/json' -H 'X-CSRF-Protection: 1' \
  -H "X-Client-Version: $v" \
  -d '{"email":"test@example.com"}' | jq -r .loginLink)
curl -s -c /tmp/tayaway-cookies.txt -X POST http://localhost:9292/api/auth/verify \
  -H 'Content-Type: application/json' -H 'X-CSRF-Protection: 1' \
  -H "X-Client-Version: $v" \
  -d "{\"token\":\"${link#*token=}\"}"
# subsequent requests:
#   curl -b /tmp/tayaway-cookies.txt -H "X-Client-Version: $v" http://localhost:9292/api/auth/me
```

## Notes

- The user must already exist. `mise run db:reset` seeds `test@example.com`,
  `alice@example.com`, `bob@example.com`, `charlie@example.com`,
  `diana@example.com` (see `backend/db/seed_dev.rb`).
- `login-link` is rate limited even in dev: 3 requests per hour per email,
  5 per minute per IP (`backend/lib/rate_limiter.rb`). If `loginLink` comes
  back `null`, the response is `Rate limit exceeded`: switch to another
  seeded user, or clear the dev throttles with
  `psql -U tayaway tayaway_development -c "DELETE FROM rate_limits WHERE key LIKE '%auth/login-link%'"`.
- Links are single-use and expire; requesting a new one invalidates earlier
  unused links for that user, so always use the freshest one.
- All mutating requests need the `X-CSRF-Protection: 1` header.
- E2E servers (:9293/:5174) are different: use `POST /api/test/session`
  there (see `e2e/helpers.ts`), which is disabled in development.
