# Copilot Instructions — Facile-Apps

AI-assisted development guidance for this repository. Read `ARCHITECTURE.md` at the repo root for the full picture; this file is the condensed rule set.

## What this repo is

A single **Fastify (Node.js ≥ 22, ESM)** server in `apps/` hosting demo applications for [Facile](https://facile.pingidentity.cloud) (Ping Identity) deployments: a Token Exchange (RFC 8693) demo, a CIMD (Client ID Metadata Document) demo, a PingOne Protect bot-attack demo (Puppeteer), PF AuthN widget pages, and a Kubernetes pod log viewer. **No TypeScript, no build step, no tests, no CI.** The repo had no commits until 2026-12-01 — history will not help you; this file and ARCHITECTURE.md are the context.

## The deployment chain (you cannot ship from here alone)

Three repos work together; this one is only the app:

1. **Facile-Apps** (here) — the Docker image `pricecs/facile-apps:latest` is **built and pushed manually** from `apps/`. There is no CI. Deployments track `:latest`; running pods only pick up a new image after a rollout restart.
2. **helm-charts** repo — the `ping-facile` chart owns ingress paths, the ServiceAccount/RBAC for `/logs`, env vars, and the `cimd.json` mount. A new route is a **404 until its path is added to the chart's ingress**.
3. **Facile-Deployer-Container** → GitHub Action that `helm upgrade`s into a fresh per-release namespace.

Consequences: when a user reports "my route 404s" or "my change isn't live", the causes in order are (1) ingress path missing in the chart, (2) image not rebuilt/pushed or pods not rolled, (3) helm release failed. Never claim a change is "deployed" — the most you can do here is build the image.

## Commands

```bash
cd apps
npm ci          # install from lockfile (107 packages)
npm start       # node server.js — listens on 0.0.0.0:3000, PORT is hard-coded
node --check server.js   # minimum syntax gate; there is no test suite
docker build -t pricecs/facile-apps:latest .   # from apps/ — also validates the Dockerfile
```

Local env: copy var names from `apps/.env` (`RELEASENAME`, `DEBUG`) — never commit it. Note `DEBUG` truthiness: any non-empty string (even `"false"`) turns on verbose Fastify logging.

**OAuth demos will not complete over plain `http://localhost`** — every issuer/redirect/client-id is derived from `req.hostname` as `https://<host>/...` (the app always runs behind an nginx ingress with `trustProxy: true`). Local work is limited to routes that don't round-trip PF (`/`, `/getRuntimeDetails`, `/logs`, static pages).

## Code layout & conventions

- **Single-file server**: ALL route handlers live in `apps/server.js` (~1180 lines), organized by `/*** banner comment ***/` sections. Follow this — don't split into modules or introduce a framework without team direction.
- **Server-rendered UI** (CIMD, Token Exchange pages) is inline template strings inside `server.js`, sharing `TX_STYLES` and `MERMAID_SCRIPT` constants and the `page()`-style layout with the factory-bar header.
- **Multi-page static UIs** (log viewer, widget, protect) live under `apps/public/` served by `@fastify/static` at `/`. The log viewer (`public/logs/index.html`) is a self-contained vanilla-JS SPA — no framework, no bundler.
- **Design system — "The Andon Board"** (`apps/public/facile-apps.css`): warm paper `#f4f2ec` ground, ink `#191d1f`, Ping crimson `#e8114b` = brand/ready/action only, amber `#d9930d` = warning, vermilion `#c23b2e` = faults/errors only. Archivo for prose, IBM Plex Mono for machine-reported strings, dashed hairlines, flat offset shadows (never glows). Use the CSS custom properties; never hard-code colors. The server-rendered pages duplicate these tokens in the inline `TX_STYLES` string in `server.js` — **if you change the palette, change both**. The `public/widget/` and `public/protect/` pages are legacy (Bootstrap) — do not copy their patterns.
- **Runtime config pattern**: cookie-over-env (`getTxConfig` in server.js) — browser cookies override `TX_*` env vars so demos self-configure without Helm changes. Extend this pattern for new configurable demo knobs.
- **Kubernetes API access**: reuse the existing helpers (`k8sInCluster`, `k8sRequestOptions` — reads the projected SA token per request because tokens rotate; CA-pinned). Validate any pod/container name against `K8S_NAME_RE` before splicing into an API path. Never cache the SA token.
- **Node ≥ 22 only**: ESM (`type: "module"`), native `fetch`, `base64url` encoding. No `require`, no `node-fetch`.

## Sharp edges — do not repeat these mistakes

- **Bot demo (`/protect/attack/:action`) has fire-and-forget async IIFEs**: the handler returns before the Puppeteer work finishes, and a rejection inside is an unhandled rejection that **crashes the Node process** (pod restart). If you touch this route, make it properly async with try/catch. Unknown `:action` values return an empty 200 (no `default:` case).
- **Server-rendered pages do not HTML-escape dynamic values** (query params, error bodies, cookie config are interpolated raw). Existing demos accept this for demo-namespace use; any NEW page you generate must escape untrusted values — the log viewer's `esc()` helper is the pattern.
- **JWTs are decoded, never signature-verified** — display-only by design; don't build real auth on them.
- **No authentication exists anywhere.** `/logs` exposes all container logs in the namespace to anyone who can reach the ingress. Accepted for demo namespaces; don't point the app at sensitive namespaces and don't "fix" this silently — it's a product decision.
- **Client secrets ride in httpOnly cookies** (Token Exchange config form). Demo-grade; don't move them to `localStorage`, don't log them.
- **`cimd.json` is Helm-mounted, not committed** — `public/cimd.json` exists only when the chart's `useCases.agentic` is enabled. Code that reads it must handle absence (see `/cimd-demo`).
- **A stale comment claims RBAC lives at `apps/k8s/logs-rbac.yaml`** — that file doesn't exist here; the Role/Binding ship in the helm-charts repo (chart ≥ 0.6.18). Don't re-propagate the stale path in new code/messages.
- **`.hardening-backup/` at the repo root is a pre-hardening snapshot**, not live code — never edit or reference it.

## Verification before you claim done

There are no tests. Minimum bar:

1. `node --check apps/server.js`
2. `npm start` in `apps/` boots and logs "Your app is listening on http://0.0.0.0:3000"
3. `curl http://localhost:3000/getRuntimeDetails` returns JSON
4. Exercise the route(s) you changed in a browser
5. If you touched the Dockerfile: `docker build` succeeds

State plainly that in-cluster/ingress behavior (OAuth flows, `/logs` API, k8s features) could not be verified locally.
