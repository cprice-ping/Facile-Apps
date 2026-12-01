# Architecture — Facile Apps

This repository is the **apps container** of the [Facile](https://facile.pingidentity.cloud) demo stack: a single Fastify (Node.js, ESM) server that hosts the demonstration applications an SE launches when piloting a Facile deployment. It is deliberately small — one server file, a handful of static pages, no build step — but it is consumed only through Kubernetes and sits in a three-repo deployment chain, so most of its operational behavior is invisible in this tree.

Written for the engineers inheriting the service: what each piece does, why it is the way it is, and where the sharp edges live. A companion file, [`.github/copilot-instructions.md`](.github/copilot-instructions.md), carries the condensed rules for AI-assisted development.

---

## 1. The three-repo deployment chain

Facile-Apps does not deploy itself. Understanding the chain is a prerequisite for touching anything here:

```
┌──────────────────────────┐
│ Facile-Apps   (this repo)│  Node/Fastify app + Dockerfile
│                          │  image BUILT & PUSHED MANUALLY to
│                          │  pricecs/facile-apps:latest
└────────────┬─────────────┘
             │ image referenced by…
┌────────────▼─────────────┐
│ helm-charts repo         │  charts/facile/ — the "ping-facile" chart
│                          │  ingress paths, RBAC, env, SA, cimd.json mount
│                          │  published by committing a version bump + package + index
└────────────┬─────────────┘
             │ chart consumed by…
┌────────────▼─────────────────────────────────────┐
│ Facile-Deployer-Container → GitHub Action        │
│ (in Sample-CIAM-Deployment)                      │
│ posts base64 values → helm upgrade into a fresh  │
│ per-release namespace (facile-<word>-<word>)     │
└──────────────────────────────────────────────────┘
```

| Layer | Owns | First failure mode to check |
|---|---|---|
| This repo (`apps/`) | App code, static pages, Dockerfile | Stale image. The image is pushed **manually**, deployments run `:latest` with `imagePullPolicy: Always` — a rebuild changes nothing until pods are rolled. |
| helm-charts (`ping-facile`) | Ingress path list, ServiceAccount + read-only RBAC for `/logs`, env vars, `cimd.json` mount | 404 on a new route ⇒ its path isn't in the chart's `ingress-clients.yaml` yet. |
| Deployer / GH Action | Namespace per release, `helm upgrade` | A failed release never runs post-install hooks (the `pingconfig` job), so "works locally" ≠ "works in the release". |

Consequences that shape day-to-day work:

- **Shipping a route is a three-step act**: (1) code here, (2) add the path to the chart's ingress list, (3) build + push the image manually and roll the pods. Missing any step yields a 404 or stale behavior — and **this repo has no CI** to catch it.
- **Versioning is loose.** Deployments track `:latest`. The version signals are `apps/package.json` (`0.0.4`) and a Dockerfile `LABEL version="0.1.0"` that does *not* track the package version.
- **`cimd.json` is Helm-mounted, not committed.** The `/cimd-demo` page reads `public/cimd.json` from disk at request time (`apps/server.js:165`); if `useCases.agentic` is not enabled in chart values, the file is absent and the page shows a configuration hint instead.

## 2. Repository layout

```
Facile-Apps/
├── ARCHITECTURE.md            ← this document
├── README.md                  ← end-user view of the three demos
├── .gitignore                 ← note: ignores all dotfiles; see §9
└── apps/                      ← the only build unit (docker build context)
    ├── server.js              ← ALL routes + 2 server-rendered UIs (~1180 lines)
    ├── package.json           ← ESM ("type": "module"), engines node >=22.12
    ├── package-lock.json      ← 107 packages, lockfile v3
    ├── Dockerfile             ← 2-stage hardened image (details in §7)
    ├── .dockerignore          ← keeps .env, README, Dockerfile out of the context
    ├── .env                   ← local dev only: RELEASENAME, DEBUG (never committed)
    ├── LICENSE                ← MIT
    ├── node_modules/          ← npm ci from lockfile
    └── public/                ← static files, served by @fastify/static at "/"
        ├── index.html         ← hub page at "/"
        ├── facile-apps.css    ← shared "Andon Board" design system (§6)
        ├── logs/index.html    ← Pod Log Viewer UI — self-contained SPA, no build
        ├── protect/index.html ← P1 Protect bot demo UI (Bootstrap)
        └── widget/
            ├── main-styles.css          ← older stylesheet for the widget pages
            ├── redirect/index.html      ← PF AuthN API Widget, redirect mode
            ├── redirectless/index.html  ← PF AuthN API Widget, redirectless (pi.flow)
            ├── redirectless/authenticated.html  ← token display after redirectless flow
            └── scripts/                 ← vendored Ping SDKs (Signals 5.2.7, Protect profiling)
```

`.hardening-backup/` (root, git-ignored) holds pre-hardening snapshots of `server.js`/`Dockerfile` for reference only — it is not the live code.

## 3. Runtime model

- **Boot** (`apps/server.js:1-50`): dotenv → Fastify with `trustProxy: true` (the app always sits behind the nginx ingress; `req.hostname` reflects forwarded host headers) and `ignoreTrailingSlash: true`. Registers `@fastify/static` (root `public/`, prefix `/`), `@fastify/formbody`, `@fastify/cookie`. Listens on **`0.0.0.0:3000` — the port is hard-coded**, there is no `PORT` env support.
- **Logging**: `logger: process.env.DEBUG` — any non-empty value (even the string `"false"`) enables verbose Fastify/Pino request logging; unset or empty disables it. In-cluster console output goes to the very pod logs the `/logs` viewer reads.
- **No persistence.** No database, no sessions on the server; the only state is browser cookies and `localStorage` (widget pages). Every request is independent.
- **Native `fetch`** (Node ≥ 22) is used for all outbound OAuth calls; `node-fetch` import remains commented out. Puppeteer drives the distro chromium for the bot demo.
- **Hostname-driven URLs**: every OAuth issuer, redirect URI and client id is derived at request time from `req.hostname` — `https://${hostname}/as/token.oauth2`, `https://${hostname}/callback`, client id `https://${hostname}/cimd.json`. This only works behind the ingress with TLS terminated upstream and the correct `Host` forwarded. Running over plain `http://localhost` produces `https://localhost/...` URLs that will not complete an OAuth flow — local testing of the demos requires host-header trickery or an ingress-like proxy.
- **`RELEASENAME` is the integration key**: the widget pages build `https://${RELEASENAME}.ping-devops.com` for the PF base URL, the bot demo targets the same host, and the hub/log-viewer display it. Unset ⇒ those features target `undefined.ping-devops.com`.

## 4. Feature & route inventory

Eleven route handlers in `apps/server.js` plus static serving. All server-rendered pages share a "factory bar" header (F badge + FACILE wordmark) and the inline `TX_STYLES` block (`server.js:391`).

| Method | Path | Defined | Purpose |
|---|---|---|---|
| GET | `/` | static `public/index.html` | Hub: links to Log Viewer, Token Exchange, CIMD; shows release name via `/getRuntimeDetails` |
| GET | `/getRuntimeDetails` | `server.js:238` | `{ releaseName }` — consumed by hub, log viewer, widget pages; also the Docker HEALTHCHECK target |
| GET | `/cimd-demo` | `server.js:158` | CIMD (Client ID Metadata Document) demo: renders the metadata doc, generates PKCE (verifier stored in `cimd_pkce` cookie scoped to `/callback`), links to PF `/as/authorization.oauth2` |
| GET | `/callback` | `server.js:57` | CIMD redirect URI: exchanges `?code=` for tokens (PKCE verifier from cookie if present), decodes the id_token payload and renders claims |
| GET | `/token-exchange` | `server.js:477` | RFC 8693 demo start: config form (9 fields) + Authorize button; sets `tx_state` CSRF cookie |
| POST | `/token-exchange/config` | `server.js:445` | Persists demo config into `tx*` cookies (clear-then-set: blank fields delete saved values) |
| GET | `/token-exchange/callback` | `server.js:666` | Three server-side steps: auth code → person access token; agent token; token-exchange grant → OBO token. Renders decoded claims with the `act` claim highlighted |
| POST | `/protect/attack/:action` | `server.js:248` | `action=login\|register`: Puppeteer drives distro chromium through the PF SAML login (or registration, seeded from randomuser.me), returns a base64 screenshot + SUCCESS/FAILED |
| GET | `/logs` | `server.js:1021` | Serves the Pod Log Viewer SPA |
| GET | `/logs/api/pods` | `server.js:1028` | Pod list with per-container state/restarts via the Kubernetes API |
| GET | `/logs/api/logs` | `server.js:1078` | One-shot container log snapshot (proxy of `GET .../pods/{pod}/log`) |
| GET | `/logs/api/stream` | `server.js:1120` | SSE live-follow stream (`follow=true` upstream, heartbeat every 15 s, reply hijacked) |
| * | `/*` | `@fastify/static` | Everything else under `public/` (widget pages, vendored scripts, CSS) |

### 4.1 Token Exchange demo mechanics

- **Config precedence** (`getTxConfig`, `server.js:376-389`): per-browser cookies **override** env vars. The cookie names pair 1:1 with `TX_*` env vars:

  | Cookie | Env var | Role |
  |---|---|---|
  | `txCid` / `txCs` | `TX_CLIENT_ID` / `TX_CLIENT_SECRET` | Person (subject) client, auth-code grant |
  | `txEcid` / `txEcs` / `txEscope` | `TX_EXCHANGE_CLIENT_ID` / `_SECRET` / `_SCOPE` | Exchange caller (confidential client) |
  | `txAcid` / `txAcs` / `txAiss` / `txAscope` | `TX_AGENT_CLIENT_ID` / `_SECRET` / `_ISSUER` / `_SCOPE` | Agent (actor) client |
  | `tx_state` | — | CSRF state for the authorize round-trip |
  | `cimd_pkce` | — | PKCE verifier for the CIMD flow (path-scoped to `/callback`) |

  This is why the demo is "self-configuring without Helm changes": an SE pastes client credentials into the form; they live in httpOnly cookies, not in the cluster.
- **Agent token priority** (`server.js:740-790`): explicit `agentClientId` wins (client_credentials against PF, or against an external issuer via `.well-known/openid-configuration` discovery — e.g. PingOne); otherwise, if the pod has a ServiceAccount token file, the **pod's own k8s SA JWT** is used as `actor_token`. `actor_token_type` is chosen accordingly: external issuer/k8s ⇒ `urn:ietf:params:oauth:token-type:jwt`, PF-issued CC token ⇒ `...:access_token` (PF can introspect its own).
- The `/token-exchange` page advertises "k8s SA token detected" only when the token file exists **and** no explicit agent client is configured (`server.js:482-483`).

### 4.2 Pod Log Viewer mechanics

- **In-cluster detection** (`k8sInCluster`, `server.js:936`): SA token file present **and** `KUBERNETES_SERVICE_HOST` set. Otherwise the API endpoints return 503 with an explanatory message.
- **Auth to the API server**: the pod's own projected ServiceAccount token, read **per request** (projected tokens rotate — deliberately never cached, `server.js:939-953`), against `KUBERNETES_SERVICE_HOST` with the mounted CA.
- **Namespace resolution order** (`server.js:955-964`): SA `namespace` file → `POD_NAMESPACE` env → namespace claim inside the SA token → `"default"`.
- **RBAC**: read-only `pods get/list` + `pods/log get` in the app's own namespace. The 403 error message points at `apps/k8s/logs-rbac.yaml` — **that file does not exist in this repo**; the Role/Binding actually ship in the `ping-facile` chart (dedicated SA `<release>-facile-apps` since chart 0.6.18, the `/logs` ingress path since 0.6.19). Treat that filename as stale.
- **Frontend** (`public/logs/index.html`): no framework, no build. SSE with pause/resume buffering, 5000-line render cap, auto-refresh pod list every 30 s, follows the "Andon Board" design (pod list = andon line: running/faulting/waiting/done lamps). Pod names are displayed with the release prefix trimmed; full names drive all API calls.
- **Input hardening**: pod/container names are validated against a strict regex + length cap before being spliced into API paths (`server.js:1004-1012`); `tailLines` is parsed to a positive integer. Keep this pattern for anything that touches the API server.

### 4.3 Bot / Protect demo mechanics

- Puppeteer launches headless chromium per request (new browser each time, closed at the end) and drives the PF-hosted SAML login or registration form; the result screenshot is returned base64-encoded to `public/protect/index.html` which renders it.
- **Robustness caveat**: each `case` kicks off an async IIFE and returns immediately; `res.send` happens later inside the IIFE. Any rejection inside it (e.g. chromium fails to launch, randomuser.me unreachable) is an **unhandled promise rejection — which terminates the Node process** — taking the pod down with it. If you touch this code, wrap the IIFE bodies in try/catch or make the handler `async` and await them.
- The `switch` has no `default`: unknown `:action` yields an empty 200.
- Registration data comes from a live call to `randomuser.me` — an external dependency that fails the demo (and see caveat above) when unreachable.

### 4.4 Widget demos (static pages)

- `redirect/` and `redirectless/` host the [PF AuthN API widget](https://github.com/pingidentity/pf-authn-js-widget) (loaded from Ping-hosted CDNs — `downloads.pingidentity.com` for the entry pages, an npm build via jsDelivr for `authenticated.html`), plus vendored PingOne Signals 5.2.7 and Protect device-profiling scripts under `widget/scripts/`. `pingone-risk-management-embedded.js` and `widget/redirectless/scripts/redirectless.js` are present but their `<script>` tags are commented out.
- These pages are **pre-Andon-Board**: Bootstrap + `widget/main-styles.css`, Glitch-era logo from `cdn.glitch.com`, tokens stashed in `localStorage` (`releaseName`, `accessToken`, `idToken`). They are the legacy corner of the tree; don't take them as the styling pattern.

## 5. Configuration surface

| Env var | Read where | Effect |
|---|---|---|
| `RELEASENAME` | boot log, `/getRuntimeDetails`, bot demo, (indirectly) widget pages | Release/namespace identity; builds `https://<RELEASENAME>.ping-devops.com` targets |
| `DEBUG` | Fastify `logger` option | Any non-empty value enables verbose request logging |
| `TX_*` (9 vars) | `getTxConfig` | Defaults for the Token Exchange demo; overridden by cookies |
| `K8S_SA_DIR` | k8s helpers | Override the SA mount path (tests) |
| `POD_NAMESPACE` | `k8sNamespace` | Namespace fallback |
| `KUBERNETES_SERVICE_HOST` / `_PORT_HTTPS` | k8s helpers | Injected by Kubernetes; enable in-cluster mode |

## 6. Design system — "The Andon Board"

The UI follows a deliberately committed world shared with the sibling Facile Deployer app: the namespace is a production line, pods are stations with andon lamps, logs are the machine's stamped report.

- Tokens live once in `apps/public/facile-apps.css` (`:root`): warm paper ground `#f4f2ec`, ink `#191d1f`, **Ping crimson `#e8114b` as the single committed color** (brand/ready/action), amber `#d9930d` = warning, vermilion `#c23b2e` = faults only, Archivo for human voice, IBM Plex Mono for anything the machine reports, dashed printed-form hairlines, inset-shadow lamps, flat offset shadows (never glows).
- Server-rendered pages (CIMD, Token Exchange) duplicate the tokens in the inline `TX_STYLES` string in `server.js` — a known duplication; keep both in sync if you change the palette.
- The design contract and review history live in `.impeccable/` (git-ignored). The hub and log viewer follow it; the widget and protect pages predate it (Bootstrap).

## 7. Container image

`apps/Dockerfile` is two-stage on `node:26-slim` with hardening decisions documented inline:

- `PUPPETEER_SKIP_DOWNLOAD=1` in the deps stage; the runtime installs **Debian's `chromium`** instead of Puppeteer's bundled Chrome-for-Testing (~500 MB and a duplicate CVE surface avoided). `PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`.
- npm/corepack are **deleted from the runtime image** — the app runs `node server.js` and never invokes npm, so npm's vendored dependency CVEs don't ship.
- `tini` as PID 1 (signal forwarding, reaping chromium subprocesses); runs as the unprivileged `node` user (uid 1000); app files owned by node.
- `HEALTHCHECK` polls `/getRuntimeDetails` locally.
- `npm ci --omit=dev` from the lockfile; the npm cache never leaves the deps stage.

Note the deliberate drift: `engines` says node ≥ 22.12 (for native fetch etc.), the image is node 26. Local dev should be ≥ 22; the image is the compatibility contract that matters.

## 8. Security posture (demo-grade, by intent)

This app runs in throwaway demo namespaces and holds no data of its own, but know exactly what that means before changing anything:

- **No authentication anywhere.** Anyone who can reach the ingress path can read **every pod's logs in the namespace** (`/logs`), submit arbitrary config, and trigger puppeteer runs. This is accepted for demos — do not point this at a namespace with sensitive logs.
- **Secrets ride in cookies**: the Token Exchange form stores client secrets in httpOnly (but not `secure`, not encrypted) cookies on the viewer's browser. They round-trip through the server on every request.
- **Server-rendered pages do not escape HTML**: query params (`error_description`), token-exchange error bodies, and cookie-sourced config are interpolated into templates raw. The log viewer frontend does escape (`esc()`); the server pages do not. Any *new* page must escape — don't copy the old pattern.
- **JWTs are decoded, never verified** — explicitly fine for display-only demos (`server.js:114-119`); don't build authorization on these claims.
- **CSRF state check is soft**: the `/token-exchange` state guard only fires if the `tx_state` cookie is present (`server.js:686-692`); the CIMD flow has no state at all.
- Outbound calls include third parties: `randomuser.me` (registration data), Google Fonts, `cdn.jsdelivr.net` (Mermaid, Bootstrap), `downloads.pingidentity.com` (widget), hotlinked Ping favicon. In an air-gapped environment these degrade or fail.

## 9. Build, deploy, and repo mechanics

- **Run locally**: `cd apps && npm ci && npm start` (port 3000). Copy `.env` from the var list in §5 (`RELEASENAME` + `DEBUG`). Remember §3: OAuth demos won't complete over plain localhost.
- **Ship an image** (manual, no CI): `docker build -t pricecs/facile-apps:latest apps/ && docker push pricecs/facile-apps:latest`, then roll pods (delete/restart) — `:latest` + `imagePullPolicy: Always` only re-pulls on pod recreation.
- **Chart-side changes** (ingress paths, RBAC, env, `cimd.json`) live in the helm-charts repo: bump the version in `Chart.yaml` (with a changelog comment), `helm package charts/facile -d .`, `helm repo index . --url .`, commit + push — the push *is* the publish.
- **Git mechanics** (this repo had no commits at the time of writing): the root `.gitignore` uses a blanket `.*` dotfile ignore with negations (`!.gitignore`, `!.gitattributes`, `!*/.dockerignore`, `!.github/`) so the repo-hygiene files — both `.gitignore`s, `apps/.gitattributes`, `apps/.dockerignore`, and `.github/copilot-instructions.md` — are tracked. Everything else dot-prefixed (`.env`, `.impeccable/`, `.hardening-backup/`, `.DS_Store`) stays local. `apps/.env` carries only non-secret local dev values today, but treat it as secret-by-convention: it is ignored and must never be committed.
- **There are no tests, no linter, no CI.** Minimum verification for a change: `node --check apps/server.js`, `npm start`, and exercise the affected route(s) in a browser against a release namespace. The Docker image build itself is a useful syntax gate (`docker build apps/`).

## 10. Conventions for new work

1. **Single-file server is the established convention.** Routes + their server-rendered UI live in `apps/server.js`, sectioned by banner comments; static, multi-page UIs (log viewer) live under `public/`. Keep new demos in this shape unless the team decides otherwise.
2. **Server-rendered pages**: reuse the `page()` helper pattern, `TX_STYLES`, the factory-bar header, and Mermaid (`MERMAID_SCRIPT`) for diagrams. Escape any dynamic value.
3. **Static pages**: build on `facile-apps.css` tokens; never hard-code colors outside the `:root` palette.
4. **Runtime-provided config** follows the cookie-over-env pattern (`getTxConfig`) so demos stay self-configuring without Helm changes; anything needing cluster changes belongs in the chart + this doc.
5. **K8s API access** must reuse the helpers (`k8sInCluster`, `k8sRequestOptions` — fresh token per request, CA-pinned) and the name-validation regex; never trust request params into API paths.
6. **New routes need the chart's ingress path** before they are reachable — same for anything mounted into `public/` by Helm (like `cimd.json`).
7. **Node ≥ 22 only** (ESM top-level, native fetch, `base64url` encoding everywhere).

## 11. Known quirks & debt register

| Item | Where | Note |
|---|---|---|
| Stale RBAC doc reference | `server.js:926`, 403 message in `/logs/api/pods` | Points to `apps/k8s/logs-rbac.yaml`, which isn't in this repo; RBAC ships in the helm chart |
| Hardcoded "3 routes" | `public/index.html` runtime panel | Cosmetic; actual handler count is higher |
| Unhandled promise rejections in bot demo | `server.js:254`, `server.js:301` | Can crash the pod (see §4.3) |
| Docker `LABEL version` ≠ `package.json` version | `Dockerfile:25` | 0.1.0 vs 0.0.4; pick one source of truth when touching |
| `TX_STYLES` duplicates design tokens | `server.js:391` | Keep in sync with `facile-apps.css` |
| Manual image push, `:latest` | deployment chain §1 | Biggest source of "my change isn't live" confusion |
| Widget/Protect pages on Bootstrap + Glitch assets | `public/widget`, `public/protect` | Legacy corner, not restyled to Andon Board |
| Glitch origin artifacts | `package.json` repository URL, widget logo URL | Historical; harmless |
| `logger: process.env.DEBUG` truthiness | `server.js:23` | `DEBUG=false` (string) turns logging *on* |
| `ignoreTrailingSlash` deprecated | `server.js:24` | Fastify warns `FSTDEP022` at boot — will be removed in fastify@6; migrate to `routerOptions.ignoreTrailingSlash` on the next Fastify major bump |

---

*Maintained by hand — update this document whenever a route, config surface, or chain behavior changes. Last substantive review: 2026-12-01.*
