# syntax=docker/dockerfile:1

########################################
# Stage 1 — install npm dependencies
########################################
FROM node:26-slim AS deps

# Puppeteer would otherwise download its own Chrome-for-Testing build during
# npm install (a ~500MB duplicate of Debian's chromium, with its own CVE
# surface). We use the distro chromium at runtime instead.
ENV PUPPETEER_SKIP_DOWNLOAD=1

WORKDIR /app

# Reproducible install from the lockfile; omit dev dependencies.
# The npm cache never leaves this stage.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

########################################
# Stage 2 — runtime
########################################
FROM node:26-slim

LABEL version="0.1.0"
LABEL description="Applications used to integrate with Facile"
LABEL maintainer="Chris Price <cprice@pingidentity.com>"

# Install only what the app needs at runtime:
#   chromium         - browser driven by Puppeteer (no bundled download)
#   tini             - PID 1: forwards signals, reaps browser subprocesses
#   fonts-liberation - keeps rendered pages/screenshots legible
# --no-install-recommends and the list cleanup keep the layer lean.
RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends \
        chromium \
        tini \
        fonts-liberation \
    && apt-get autoremove -y \
    && apt-get autoclean -y \
    && rm -rf /var/lib/apt/lists/*

# Drive the distro chromium, not a puppeteer-bundled build
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    NODE_ENV=production \
    NPM_CONFIG_LOGLEVEL=warn

# The app runs with `node server.js` — it never invokes npm. npm bundles its
# own vendored dependency tree (undici, brace-expansion, etc.), which was
# shipping all of npm's CVEs into the image. Strip npm, npx and corepack.
RUN rm -rf /usr/local/lib/node_modules/npm \
           /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

WORKDIR /app

# App code and dependencies, owned by the unprivileged runtime user
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node public ./public

# Unprivileged user built into the official node images (uid 1000)
USER node

EXPOSE 3000

# tini as PID 1, then the app
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "./server.js"]

# Lightweight liveness probe against the app's own status endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/getRuntimeDetails').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
