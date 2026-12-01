// NodeJS imports
import { fileURLToPath } from "url";
import { readFileSync, existsSync } from "fs";
import crypto from "crypto";
import path from "path";
import * as dotenv from 'dotenv' // see https://github.com/motdotla/dotenv#how-do-i-use-dotenv-with-import
dotenv.config()
import puppeteer from "puppeteer";

console.log("ReleaseName: ", process.env.RELEASENAME)

// External libraries
import Fastify from "fastify";
// import fetch from "node-fetch";

// Initialize variables that are no longer available by default in Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Require the fastify framework and instantiate it
const fastify = Fastify({
  // Set this to true for detailed logging
  logger: process.env.DEBUG,
  ignoreTrailingSlash: true,
  trustProxy: true
});

// Setup our static files
fastify.register(import("@fastify/static"), {
  root: path.join(__dirname, "public"),
  prefix: "/" // optional: default '/'
});

// fastify-formbody lets us parse incoming forms
fastify.register(import("@fastify/formbody"));

// fastify-cookie lets us handle cookies
fastify.register(import("@fastify/cookie"));

// Run the server and report out to the logs
fastify.listen(
  { port: 3000, host: "0.0.0.0" },
  function (err, address) {
    if (err) {
      console.error(err);
      process.exit(1);
    }
    console.log(`Your app is listening on ${address}`);
  }
);

/******************************************
 * CIMD - Authorization Code callback + token exchange
 * PF redirects here with ?code=. The server exchanges it for tokens
 * and renders the token claims — simulating a CIMD-aware client (e.g. MCP).
 *****************************************/
fastify.get("/callback", async (req, reply) => {
  const { code, state, error, error_description } = req.query;
  const hostname = req.hostname;
  const clientId   = `https://${hostname}/cimd.json`;
  const redirectUri = `https://${hostname}/callback`;
  const tokenEndpoint = `https://${hostname}/as/token.oauth2`;

  const page = (title, bodyHtml) => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<link rel="shortcut icon" href="https://www.pingidentity.com/etc.clientlibs/settings/wcm/designs/pic6/assets/resources/images/favicon-new.png">
<style>${TX_STYLES}</style></head>
<body>
<header class="factory-bar">
  <div class="brandmark"><span class="badge-f">F</span><a href="/" class="wordmark">FACILE</a></div>
  <div class="bar-release">FACILE APPS</div>
</header>
<main class="wrap">${bodyHtml}</main>
</body></html>`;

  if (error) {
    return reply.type('text/html').send(page('Authorization Error',
      `<h1>Authorization <em class="err">Error</em></h1>
       <p><strong>${error}</strong>${error_description ? ': ' + error_description : ''}</p>
       <a href="/cimd-demo">&larr; Try again</a>`
    ));
  }

  // Exchange authorization code for tokens
  let tokens = null;
  let tokenError = null;
  try {
    const codeVerifier = req.cookies?.cimd_pkce;
    const tokenParams = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri });
    if (codeVerifier) tokenParams.set('code_verifier', codeVerifier);

    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenParams
    });
    const body = await res.json();
    if (!res.ok) tokenError = JSON.stringify(body, null, 2);
    else tokens = body;
  } catch (e) {
    tokenError = e.message;
  }

  if (tokenError) {
    return reply.type('text/html').send(page('Token Exchange Failed',
      `<h1>Token Exchange <em class="err">Failed</em></h1>
       <div class="card"><div class="label">Error</div><pre>${tokenError}</pre></div>
       <a href="/cimd-demo">&larr; Try again</a>`
    ));
  }

  // Decode id_token payload (demo — no signature verification)
  let claims = {};
  if (tokens.id_token) {
    try {
      claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1], 'base64url').toString());
    } catch(_) {}
  }

  const truncate = (s, n=80) => s && s.length > n ? s.slice(0, n) + '…' : s;

  reply.type('text/html').send(page('CIMD — Tokens Received',
    `<h1>Tokens <em>Received</em></h1>
     <p class="sub">Authorization code exchanged successfully using <strong>Client ID Metadata Document</strong>.<br>
     <code>${clientId}</code></p>

     <div class="card">
       <div class="label">ID Token Claims</div>
       <pre>${JSON.stringify(claims, null, 2)}</pre>
     </div>

     <div class="card">
       <div class="label">Access Token</div>
       <pre>${truncate(tokens.access_token)}</pre>
     </div>

     ${tokens.refresh_token ? `<div class="card">
       <div class="label">Refresh Token</div>
       <pre>${truncate(tokens.refresh_token)}</pre>
     </div>` : ''}

     <div class="card">
       <div class="label">Token Type / Expires In</div>
       <pre>${tokens.token_type || ''}  ${tokens.expires_in ? tokens.expires_in + 's' : ''}</pre>
     </div>

     <p><a href="/cimd-demo">&larr; Start a new flow</a></p>`
  ));
});

/******************************************
 * CIMD - Demo initiation page
 * Shows the metadata document and starts the Authorization Code flow.
 * This simulates an MCP client that publishes its own identity via CIMD.
 *****************************************/
fastify.get("/cimd-demo", (req, reply) => {
  const hostname = req.hostname;
  const clientId   = `https://${hostname}/cimd.json`;
  const redirectUri = `https://${hostname}/callback`;

  let metadata = {};
  try {
    metadata = JSON.parse(readFileSync(path.join(__dirname, 'public', 'cimd.json'), 'utf8'));
  } catch(_) {
    metadata = { error: 'cimd.json not mounted — enable useCases.agentic in Helm values and upgrade' };
  }

  const scope = (metadata.scope || 'openid profile email').replace(/ /g, '%20');

  // PKCE — required when the CIMD client has code_challenge_method configured in PF
  const pkceVerifier  = crypto.randomBytes(32).toString('base64url');
  const pkceChallenge = crypto.createHash('sha256').update(pkceVerifier).digest('base64url');

  const authUrl = `https://${hostname}/as/authorization.oauth2` +
    `?response_type=code` +
    `&client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${scope}` +
    `&code_challenge=${pkceChallenge}` +
    `&code_challenge_method=S256`;

  reply.setCookie('cimd_pkce', pkceVerifier, { path: '/callback', httpOnly: true, sameSite: 'lax' });
  reply.type('text/html').send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>CIMD Demo</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<link rel="shortcut icon" href="https://www.pingidentity.com/etc.clientlibs/settings/wcm/designs/pic6/assets/resources/images/favicon-new.png">
<style>${TX_STYLES}</style>${MERMAID_SCRIPT}</head><body>

<header class="factory-bar">
  <div class="brandmark"><span class="badge-f">F</span><a href="/" class="wordmark">FACILE</a></div>
  <div class="bar-release">CIMD DEMO</div>
</header>
<main class="wrap">

<h1>Client ID <em>Metadata Document</em></h1>
<p class="sub">This app publishes its OAuth 2.0 client metadata at its own <code>client_id</code> URL.<br>
PingFederate fetches the document and uses it to validate the client — no pre-registration needed.</p>

<details>
<summary>How it works</summary>
<div class="mermaid">
sequenceDiagram
    actor B as Browser
    participant App as Facile App
    participant PF as PingFederate

    B->>PF: Authorize<br/>client_id = https://.../cimd.json
    Note right of PF: Unknown client — fetch metadata
    PF->>App: GET /cimd.json
    App-->>PF: Client Metadata Document
    Note right of PF: Validates redirect_uri and scopes<br/>No pre-registration needed
    PF-->>B: Login
    B->>PF: Credentials
    PF-->>B: code → /callback
    B->>App: GET /callback?code=
    App->>PF: auth_code exchange<br/>client_id = URL
    PF-->>App: id_token + access_token
    App-->>B: Token Claims
</div>
</details>

<div class="card">
  <div class="label">Client Metadata Document &nbsp;<a href="/cimd.json" target="_blank" style="font-size:11px;text-transform:none;font-weight:400;letter-spacing:0.04em">view raw ↗</a></div>
  <pre>${JSON.stringify(metadata, null, 2)}</pre>
</div>

<a class="btn" href="${authUrl}"><span>Authorize</span><span style="font-family:'IBM Plex Mono',monospace;font-size:13px;letter-spacing:0.1em;">→</span></a>

</main></body></html>`);
});

/******************************************
 * Endpoint to pass deployed environment data to the client
 *****************************************/
fastify.get("/getRuntimeDetails", (req, res) => {
    const details = {releaseName: process.env.RELEASENAME}
    console.log("Sending: ", details)
    res.send(details)
})

/******************************************
 * Bot Script - Trigger for P1 Protect demonstration
 * Client app (/bot) calls for Puppeteer script to be executed against Facile
 *****************************************/
fastify.post("/protect/attack/:action", (req, res) =>{
  
  let message=""

  switch (req.params.action){
    case "login":
      (async () => {
        const browser = await puppeteer.launch({
          headless: true,
          args: [
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-setuid-sandbox"
          ]
        });
        const p = await browser.newPage();
        console.log("Attempting Login with: ", req.body.username)
        try {
          await p.goto("https://"+process.env.RELEASENAME+".ping-devops.com/idp/startSSO.ping?PartnerSpId=Sample-SAML");
          console.log("Start URL: ", p.url())

          const usernameInput = await p.waitForSelector('input[id="username"]');
          await usernameInput.type(req.body.username);
          const passwordInput = await p.waitForSelector('input[id="password"]');
          await passwordInput.type(req.body.password);

          await Promise.all([
            p.click('#signOnButton'),
            // Look out for a Decoder NavBar element
            p.waitForSelector('#navRight', { timeout: 5000 })
          ]);

          message = "SUCCESS"

        } catch (error) {
            // Didn't get to Decoder
            console.log("URL: ", p.url())
            message = "FAILED"
        }
          
        console.log("Final URL: ", p.url())

        const screenshotData = await p.screenshot({
          format: "png",
          encoding: 'base64'
        });
      
        res.send({screenshot: screenshotData, action: req.params.action, message: message})

        await browser.close();
      })();
      break
    case "register":
      (async () => {
        const browser = await puppeteer.launch({
          headless: true,
          args: [
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--disable-setuid-sandbox"
          ]
        });
        const p = await browser.newPage();

        // Grab 1 random user data from random.me
        const userData = await fetch("https://randomuser.me/api?password=special,upper,lower,number").then(res => res.json()).then(user => {return user.results[0]})
        console.log("Attempting Registration: ", userData.login.username)

        try {
          await p.goto("https://"+process.env.RELEASENAME+".ping-devops.com/idp/startSSO.ping?PartnerSpId=Sample-SAML");
          console.log("Start URL: ", p.url())

          p.click('#registrationLink');

          await p.waitForSelector('input[id="firstName"]')

          await p.type('input[id="firstName"]', userData.name.first);
          await p.type('input[id="lastName"]', userData.name.last);
          await p.type('input[id="fullName"]', userData.name.first + " " + userData.name.last);
          await p.type('input[id="email"]', userData.email);
          await p.type('input[id="phoneNumber"]', userData.cell)
          await p.type('input[id="username"]', userData.login.username)
          await p.type('input[id="password"]', userData.login.password)


          await Promise.all([
            p.click('#signUpButton'),
            // Post Registration - Session should be established and you're in Decoder
            p.waitForSelector('#navRight', { timeout: 5000 })
          ]);

          message = "SUCCESS"

        } catch (error) {
          console.log("URL: ", p.url())
          message = "FAILED"
        }

        const screenshotData = await p.screenshot({
          format: "png",
          encoding: 'base64'
        });

        console.log("Final URL: ", p.url())
        res.send({screenshot: screenshotData, action: req.params.action, message: message})

        await browser.close();
    })();
  }
})

/******************************************
 * TOKEN EXCHANGE DEMO — helpers
 *****************************************/
function txDecodeJwt(token) {
  if (!token) return {};
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  } catch (_) { return { raw: String(token).slice(0, 80) }; }
}

function txTruncate(token, n = 48) {
  if (!token) return '';
  return String(token).length > n ? String(token).slice(0, n) + '…' : String(token);
}

// Cookie-first config: cookies (set via /token-exchange/config form) override env vars.
// This lets the demo be self-configuring without any Helm/k8s changes.
function getTxConfig(req) {
  const c = req.cookies || {};
  return {
    clientId:           c.txCid  || process.env.TX_CLIENT_ID            || '',
    clientSecret:       c.txCs   || process.env.TX_CLIENT_SECRET         || '',
    exchangeClientId:     c.txEcid  || process.env.TX_EXCHANGE_CLIENT_ID     || '',
    exchangeClientSecret: c.txEcs   || process.env.TX_EXCHANGE_CLIENT_SECRET  || '',
    exchangeScope:        c.txEscope|| process.env.TX_EXCHANGE_SCOPE           || '',
    agentClientId:        c.txAcid  || process.env.TX_AGENT_CLIENT_ID         || '',
    agentClientSecret:    c.txAcs   || process.env.TX_AGENT_CLIENT_SECRET     || '',
    agentIssuer:          c.txAiss   || process.env.TX_AGENT_ISSUER            || '',
    agentScope:           c.txAscope || process.env.TX_AGENT_SCOPE             || '',
  };
}

const TX_STYLES = `
  body{font-family:'Archivo',system-ui,sans-serif;font-size:16px;line-height:1.5;color:#191d1f;background:#f4f2ec;margin:0}
  ::selection{background:#e8114b;color:#fff}
  :focus-visible{outline:3px solid #d9930d;outline-offset:2px;border-radius:2px}
  .factory-bar{height:66px;background:#191d1f;color:#f4f2ec;display:flex;align-items:center;justify-content:space-between;padding:0 36px;margin-bottom:44px}
  .factory-bar .brandmark{display:flex;align-items:center;gap:12px}
  .factory-bar .badge-f{width:30px;height:30px;background:#e8114b;border-radius:4px;display:grid;place-items:center;font-family:'IBM Plex Mono',monospace;font-weight:600;font-size:13px;color:#fff}
  .factory-bar .wordmark{font-weight:800;font-size:19px;letter-spacing:0.06em;color:#f4f2ec;text-decoration:none}
  .factory-bar .bar-release{font-family:'IBM Plex Mono',monospace;font-size:12px;letter-spacing:0.06em;border:1px solid #3a4145;padding:7px 14px;border-radius:3px}
  .wrap{max-width:960px;margin:0 auto;padding:0 40px 72px}
  h1{font-size:46px;line-height:1.04;font-weight:800;letter-spacing:-0.015em;margin:0 0 8px;max-width:640px;text-wrap:balance}
  h1 em{font-style:normal;color:#e8114b}
  .sub{color:#4c5457;font-size:15px;margin:0 0 28px}
  .card{background:#fff;border:1px solid #d9d6cc;border-radius:6px;padding:18px 20px;margin:16px 0}
  .card.result{border-top:3px solid #e8114b}
  .label{font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.12em;color:#666f72;margin-bottom:8px}
  pre{margin:0;white-space:pre-wrap;word-break:break-all;font-family:'IBM Plex Mono',monospace;font-size:12px;line-height:1.7;color:#191d1f}
  .badge{display:inline-block;font-family:'IBM Plex Mono',monospace;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;background:#eceae2;color:#4c5457;padding:2px 8px;border-radius:3px;margin-left:6px;vertical-align:middle}
  .badge.k8s{background:#eceae2;color:#191d1f}
  .badge.cc{background:rgba(232,17,75,0.08);color:#b00d3a}
  input::placeholder{color:#666f72;opacity:1}
  .err{color:#8f2b21}
  .ok{color:#b00d3a}
  .error-strip{border:1.5px solid #c23b2e;background:rgba(194,59,46,0.06);color:#8f2b21;border-radius:4px;padding:11px 14px;font-size:13.5px;font-weight:500}
  .btn{display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;min-height:56px;padding:12px 24px;background:#e8114b;color:#fff;border:none;border-radius:5px;cursor:pointer;text-decoration:none;font-family:'Archivo',sans-serif;font-weight:800;font-size:17px;box-shadow:0 3px 0 #b00d3a,0 12px 22px rgba(232,17,75,0.26);transition:transform 140ms ease-out,box-shadow 140ms ease-out,background-color 140ms ease-out}
  .btn:hover{background:#f21b58;color:#fff;text-decoration:none}
  .btn:active{transform:translateY(2px);box-shadow:0 1px 0 #b00d3a,0 6px 12px rgba(232,17,75,0.22)}
  .flow{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:20px 0;padding:14px 16px;background:#fbfaf7;border:1px dashed #d9d6cc;border-radius:4px;font-size:13.5px;color:#4c5457}
  .flow .step{background:#fff;border:1px solid #d9d6cc;border-radius:3px;padding:6px 12px;font-family:'IBM Plex Mono',monospace;font-size:12px}
  .flow .arrow{color:#b00d3a;font-size:1.05rem}
  .act-highlight{background:rgba(232,17,75,0.1);border-radius:3px;padding:1px 5px}
  code{font-family:'IBM Plex Mono',monospace;font-size:0.86em;background:#eceae2;padding:2px 6px;border-radius:3px}
  .params-table{width:100%;border-collapse:collapse;font-size:12.5px}
  .params-table td{padding:6px 10px;border-bottom:1px dashed #d9d6cc;vertical-align:top}
  .params-table td:first-child{font-family:'IBM Plex Mono',monospace;font-weight:600;font-size:12px;letter-spacing:0.04em;color:#4c5457;white-space:nowrap;width:1%}
  .params-table tr:last-child td{border-bottom:none}
  details{margin:18px 0}
  details summary{cursor:pointer;user-select:none;list-style:none;display:flex;align-items:center;gap:8px;font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#4c5457;padding:6px 0}
  details summary::-webkit-details-marker{display:none}
  details summary::before{content:'';width:8px;height:8px;border-right:2px solid #666f72;border-bottom:2px solid #666f72;transform:rotate(-45deg);transition:transform 140ms ease-out;flex:none}
  details[open] summary::before{transform:rotate(45deg)}
  details[open] summary{margin-bottom:8px}
  a{color:#b00d3a}
  .mermaid{margin:4px 0 0;border-radius:6px;overflow:hidden;background:#fff;border:1px solid #d9d6cc;padding:16px}
`;

const MERMAID_SCRIPT = `<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  mermaid.initialize({ startOnLoad: true, theme: 'base', themeVariables: { fontFamily: 'system-ui,sans-serif', fontSize: '13px' } });
</script>`;

/******************************************
 * TOKEN EXCHANGE — Config form (POST)
 *****************************************/
fastify.post("/token-exchange/config", (req, reply) => {
  const { clientId, clientSecret, exchangeClientId, exchangeClientSecret, exchangeScope, agentClientId, agentClientSecret, agentIssuer, agentScope } = req.body || {};
  const cookieOpts = { path: '/token-exchange', httpOnly: true, sameSite: 'lax' };

  // Clear then re-set so empty submissions remove stale values
  reply
    .clearCookie('txCid',    { path: '/token-exchange' })
    .clearCookie('txCs',     { path: '/token-exchange' })
    .clearCookie('txEcid',   { path: '/token-exchange' })
    .clearCookie('txEcs',    { path: '/token-exchange' })
    .clearCookie('txEscope', { path: '/token-exchange' })
    .clearCookie('txAcid',   { path: '/token-exchange' })
    .clearCookie('txAcs',    { path: '/token-exchange' })
    .clearCookie('txAiss',   { path: '/token-exchange' })
    .clearCookie('txAscope', { path: '/token-exchange' });

  if (clientId)             reply.setCookie('txCid',    clientId,             cookieOpts);
  if (clientSecret)         reply.setCookie('txCs',     clientSecret,         cookieOpts);
  if (exchangeClientId)     reply.setCookie('txEcid',   exchangeClientId,     cookieOpts);
  if (exchangeClientSecret) reply.setCookie('txEcs',    exchangeClientSecret, cookieOpts);
  if (exchangeScope)        reply.setCookie('txEscope', exchangeScope,        cookieOpts);
  if (agentClientId)        reply.setCookie('txAcid',   agentClientId,        cookieOpts);
  if (agentClientSecret)    reply.setCookie('txAcs',    agentClientSecret,    cookieOpts);
  if (agentIssuer)          reply.setCookie('txAiss',   agentIssuer,          cookieOpts);
  if (agentScope)           reply.setCookie('txAscope', agentScope,           cookieOpts);

  reply.redirect('/token-exchange');
});

/******************************************
 * TOKEN EXCHANGE — Start page
 *****************************************/
fastify.get("/token-exchange", (req, reply) => {
  const hostname = req.hostname;
  const cfg = getTxConfig(req);
  // k8sAvailable: true only when no explicit agentClientId is set AND the SA token file exists.
  // If the user has configured CC/P1 credentials, those take priority over the SA token.
  const k8sFilePresent = existsSync('/var/run/secrets/kubernetes.io/serviceaccount/token');
  const k8sAvailable = k8sFilePresent && !cfg.agentClientId;

  // Which fields came from env vars vs cookies (for the form placeholder hints)
  const c = req.cookies || {};
  const src = {
    clientId:             c.txCid  ? 'cookie' : (process.env.TX_CLIENT_ID             ? 'env' : ''),
    clientSecret:         c.txCs   ? 'cookie' : (process.env.TX_CLIENT_SECRET           ? 'env' : ''),
    exchangeClientId:     c.txEcid   ? 'cookie' : (process.env.TX_EXCHANGE_CLIENT_ID     ? 'env' : ''),
    exchangeClientSecret: c.txEcs    ? 'cookie' : (process.env.TX_EXCHANGE_CLIENT_SECRET ? 'env' : ''),
    exchangeScope:        c.txEscope ? 'cookie' : (process.env.TX_EXCHANGE_SCOPE         ? 'env' : ''),
    agentClientId:        c.txAcid   ? 'cookie' : (process.env.TX_AGENT_CLIENT_ID        ? 'env' : ''),
    agentClientSecret:    c.txAcs    ? 'cookie' : (process.env.TX_AGENT_CLIENT_SECRET    ? 'env' : ''),
    agentIssuer:          c.txAiss   ? 'cookie' : (process.env.TX_AGENT_ISSUER  ? 'env' : ''),
    agentScope:           c.txAscope ? 'cookie' : (process.env.TX_AGENT_SCOPE   ? 'env' : ''),
  };

  const srcBadge = (s) => s === 'cookie'
    ? '<span class="badge cc">saved</span>'
    : s === 'env'
      ? '<span class="badge k8s">env var</span>'
      : '';

  const configForm = `
<form method="POST" action="/token-exchange/config">
  <div class="card" style="margin-bottom:0">
    <div class="label">Configuration</div>
    <p style="margin:0 0 14px;font-size:13.5px;color:#4c5457">
      These are stored as <code>httpOnly</code> cookies on this browser — no Helm changes needed.
      Leave a field blank to clear a saved value. ${k8sAvailable
        ? '<br><strong>k8s ServiceAccount token detected</strong> — Agent Client fields are optional.'
        : ''}
    </p>
    <table class="params-table" style="max-width:100%">
      <tr><td colspan="2" style="padding:8px 10px 4px;font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.12em;color:#666f72;border-bottom:1px dashed #d9d6cc;white-space:normal;overflow-wrap:anywhere">Person (subject)</td></tr>
      <tr>
        <td style="width:220px">Person Client ID ${srcBadge(src.clientId)}</td>
        <td><input name="clientId" type="text" value="${cfg.clientId}"
            placeholder="Auth Code grant, redirect URI configured"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Person Client Secret ${srcBadge(src.clientSecret)}</td>
        <td><input name="clientSecret" type="password" value="${cfg.clientSecret}"
            placeholder="Leave blank if public client"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr><td colspan="2" style="padding:12px 10px 4px;font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.12em;color:#666f72;border-bottom:1px dashed #d9d6cc;white-space:normal;overflow-wrap:anywhere">Exchange Caller — confidential client with secret</td></tr>
      <tr>
        <td>Exchange Client ID ${srcBadge(src.exchangeClientId)}</td>
        <td><input name="exchangeClientId" type="text" value="${cfg.exchangeClientId}"
            placeholder="Token Exchange grant enabled, must have a secret"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Exchange Client Secret ${srcBadge(src.exchangeClientSecret)}</td>
        <td><input name="exchangeClientSecret" type="password" value="${cfg.exchangeClientSecret}"
            placeholder="Required"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Exchange Scope ${srcBadge(src.exchangeScope)}</td>
        <td><input name="exchangeScope" type="text" value="${cfg.exchangeScope}"
            placeholder="Optional — e.g. openid profile (space-separated)"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr><td colspan="2" style="padding:12px 10px 4px;font-family:'IBM Plex Mono',monospace;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.12em;color:#666f72;border-bottom:1px dashed #d9d6cc;white-space:normal;overflow-wrap:anywhere">Agent (actor) — ${k8sAvailable ? 'k8s SA token auto-detected, fields optional' : 'client_credentials client'}</td></tr>
      <tr>
        <td>Agent Token Issuer ${srcBadge(src.agentIssuer)}</td>
        <td><input name="agentIssuer" type="text" value="${cfg.agentIssuer}"
            placeholder="https://auth.pingone.com/{envId}/as — leave blank to use PF"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Agent Client ID ${srcBadge(src.agentClientId)}</td>
        <td><input name="agentClientId" type="text" value="${cfg.agentClientId}"
            placeholder="${k8sAvailable ? 'Optional — k8s SA token will be used automatically' : 'client_credentials grant'}"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Agent Client Secret ${srcBadge(src.agentClientSecret)}</td>
        <td><input name="agentClientSecret" type="password" value="${cfg.agentClientSecret}"
            placeholder="Leave blank if client is public"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
      <tr>
        <td>Agent Scope ${srcBadge(src.agentScope)}</td>
        <td><input name="agentScope" type="text" value="${cfg.agentScope}"
            placeholder="Optional — e.g. openid (space-separated)"
            style="width:100%;padding:8px 12px;border:1.5px solid #d9d6cc;border-radius:4px;font-family:'IBM Plex Mono',monospace;font-size:13px;background:#fbfaf7;color:#191d1f"></td>
      </tr>
    </table>
    <div style="margin-top:14px;display:flex;gap:10px;align-items:center">
      <button type="submit" class="tool-btn" style="padding:10px 22px">SAVE</button>
      <span style="font-family:'IBM Plex Mono',monospace;font-size:11.5px;color:#666f72;letter-spacing:0.04em">Saving redirects back here — then click Authorize.</span>
    </div>
  </div>
</form>`;

  const isConfigured = cfg.clientId && cfg.exchangeClientId && cfg.exchangeClientSecret && (k8sAvailable || cfg.agentClientId);

  const state = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  const redirectUri = `https://${hostname}/token-exchange/callback`;
  const authUrl = isConfigured
    ? `https://${hostname}/as/authorization.oauth2` +
      `?response_type=code` +
      `&client_id=${encodeURIComponent(cfg.clientId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&scope=openid%20profile%20email` +
      `&state=${encodeURIComponent(state)}`
    : '#';

  const agentLabel = k8sAvailable ? 'k8s SA JWT' : 'client_credentials';
  const agentBadge = k8sAvailable
    ? '<span class="badge k8s">k8s SA</span>'
    : '<span class="badge cc">client_credentials</span>';
  const agentIssuerLabel = cfg.agentIssuer ? (() => { try { return new URL(cfg.agentIssuer).hostname; } catch(_) { return cfg.agentIssuer; } })() : null;
  const agentParticipant = k8sAvailable ? 'k8s ServiceAccount' : (agentIssuerLabel ? `Agent (${agentIssuerLabel})` : 'Agent Client (PF CC)');
  const agentSeqLines = k8sAvailable
    ? '    App->>Ag: Read SA token\n    Ag-->>App: k8s SA JWT (actor_token)'
    : agentIssuerLabel
      ? `    App->>Ag: client_credentials\n    Ag-->>App: actor_token`
      : '    App->>PF: client_credentials grant\n    PF-->>App: actor_token';

  reply
    .setCookie('tx_state', state, { path: '/token-exchange', httpOnly: true, sameSite: 'lax' })
    .type('text/html')
    .send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Token Exchange Demo</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&family=IBM+Plex+Mono:wght@400;500;600&display=swap">
<link rel="shortcut icon" href="https://www.pingidentity.com/etc.clientlibs/settings/wcm/designs/pic6/assets/resources/images/favicon-new.png">
<style>${TX_STYLES}</style>${MERMAID_SCRIPT}</head><body>

<header class="factory-bar">
  <div class="brandmark"><span class="badge-f">F</span><a href="/" class="wordmark">FACILE</a></div>
  <div class="bar-release">TOKEN EXCHANGE</div>
</header>
<main class="wrap">

<h1>Token <em>Exchange</em></h1>
<p class="sub">Demonstrates <strong>RFC 8693 Token Exchange</strong> — a calling service presents both
the end-user's token (<em>subject</em>) and its own identity token (<em>actor</em>) to obtain a new
On-Behalf-Of token whose <code>act</code> claim records the full delegation chain.</p>

<details>
<summary>How it works</summary>
<div class="mermaid">
sequenceDiagram
    actor U as You
    participant App as Facile App
    participant PF as PingFederate
    participant Ag as ${agentParticipant}

    U->>PF: Authorize (Person client)
    PF-->>U: Login
    U->>PF: Credentials
    PF-->>App: Authorization Code
    App->>PF: auth_code grant
    PF-->>App: subject_token (Person AT)
${agentSeqLines}
    App->>PF: token-exchange<br/>subject_token + actor_token
    PF-->>App: OBO Token
    Note over PF: act claim = agent identity
    App-->>U: Token display
</div>
</details>

${configForm}

${isConfigured ? `
<div style="margin-top:20px">
  <a class="btn" href="${authUrl}"><span>Authenticate as Person</span><span style="font-family:'IBM Plex Mono',monospace;font-size:13px;letter-spacing:0.1em;">→</span></a>
</div>` : `
<div class="line-report" style="margin-top:16px">
  ↑ Save your client details above to enable the Authorize button.
</div>`}

</main></body></html>`);
});

/******************************************
 * TOKEN EXCHANGE — Callback + exchange + display
 *****************************************/
fastify.get("/token-exchange/callback", async (req, reply) => {
  const { code, state, error, error_description } = req.query;
  const hostname = req.hostname;
  const issuer = `https://${hostname}`;
  const tokenEndpoint = `${issuer}/as/token.oauth2`;
  const redirectUri = `${issuer}/token-exchange/callback`;

  const cfg = getTxConfig(req);
  const clientId     = cfg.clientId;
  const clientSecret = cfg.clientSecret;

  const page = (title, body) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>${TX_STYLES}</style>${MERMAID_SCRIPT}</head><body>${body}</body></html>`;

  // Sanitise values for embedding in Mermaid diagram text (no colons or quotes)
  const ms = (v) => String(v || '?').replace(/[:\"]/g, '/').slice(0, 42);


  // CSRF guard
  const savedState = req.cookies && req.cookies.tx_state;
  if (savedState && savedState !== state) {
    return reply.type('text/html').send(page('State Mismatch',
      `<h1>State <em class="err">Mismatch</em></h1>
       <p>CSRF protection triggered — the <code>state</code> parameter did not match.</p>
       <a href="/token-exchange">← Try again</a>`));
  }

  if (error) {
    return reply.type('text/html').send(page('Authorization Error',
      `<h1>Authorization <em class="err">Error</em></h1>
       <p><strong>${error}</strong>${error_description ? ': ' + error_description : ''}</p>
       <a href="/token-exchange">← Try again</a>`));
  }

  // ── Step 1: Exchange auth code → person access token ──────────────────────
  let personTokens = null, personError = null;
  try {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
    });
    if (clientSecret) params.set('client_secret', clientSecret);

    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params
    });
    const body = await res.json();
    if (!res.ok) personError = JSON.stringify(body, null, 2);
    else personTokens = body;
  } catch (e) {
    personError = e.message;
  }

  if (personError) {
    return reply.type('text/html').send(page('Person Token Error',
      `<h1>Failed to get <em class="err">Person Token</em></h1>
       <div class="card"><div class="label">Error from PF</div><pre>${personError}</pre></div>
       <a href="/token-exchange">← Try again</a>`));
  }

  // ── Step 2: Get agent token ──────────────────────────────────────────────
  // Priority: explicit agentClientId (CC / PingOne) > k8s SA token (auto-fallback)
  let agentJwt = null, agentTokenType = null, agentSource = null, agentError = null;

  const k8sPath = '/var/run/secrets/kubernetes.io/serviceaccount/token';
  const agentClientId     = cfg.agentClientId;
  const agentClientSecret = cfg.agentClientSecret;
  const agentIssuer       = cfg.agentIssuer;

  if (agentClientId) {
    // Explicit config — use CC against PF or a discovered external issuer
    let agentTokenEndpoint = tokenEndpoint;
    if (agentIssuer) {
      try {
        const disc = await fetch(`${agentIssuer}/.well-known/openid-configuration`);
        if (!disc.ok) throw new Error(`HTTP ${disc.status}`);
        const discBody = await disc.json();
        if (!discBody.token_endpoint) throw new Error('No token_endpoint in discovery doc');
        agentTokenEndpoint = discBody.token_endpoint;
      } catch (e) {
        agentError = `OIDC discovery failed for ${agentIssuer}: ${e.message}`;
      }
    }
    if (!agentError) {
      try {
        const res = await fetch(agentTokenEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: agentClientId,
            ...(agentClientSecret && { client_secret: agentClientSecret }),
            ...(cfg.agentScope && { scope: cfg.agentScope }),
          })
        });
        const body = await res.json();
        if (!res.ok) agentError = JSON.stringify(body, null, 2);
        else {
          agentJwt = body.access_token;
          agentTokenType = agentIssuer
            ? 'urn:ietf:params:oauth:token-type:jwt'         // external OIDC issuer (P1) — JWT validated via JWKS
            : 'urn:ietf:params:oauth:token-type:access_token'; // PF-issued — PF can introspect its own
          agentSource = agentIssuer ? 'p1' : 'cc';
        }
      } catch (e) {
        agentError = e.message;
      }
    }
  } else if (existsSync(k8sPath)) {
    // No explicit config — fall back to the pod's own SA token
    try {
      agentJwt = readFileSync(k8sPath, 'utf8').trim();
      agentTokenType = 'urn:ietf:params:oauth:token-type:jwt';
      agentSource = 'k8s';
    } catch (e) {
      agentError = `Could not read k8s ServiceAccount token: ${e.message}`;
    }
  } else {
    agentError = 'No Agent Client ID configured and no Kubernetes ServiceAccount token found.\nGo to /token-exchange and configure an Agent Client ID.';
  }

  if (agentError) {
    return reply.type('text/html').send(page('Agent Token Error',
      `<h1>Failed to get <em class="err">Agent Token</em></h1>
       <div class="card"><div class="label">Error</div><pre>${agentError}</pre></div>
       <a href="/token-exchange">← Try again</a>`));
  }

  // Computed after agentSource is known
  const agentIssuerDisplay = cfg.agentIssuer ? (() => { try { return new URL(cfg.agentIssuer).hostname; } catch(_) { return cfg.agentIssuer; } })() : null;
  const resultAgentParticipant = agentSource === 'k8s' ? 'k8s ServiceAccount' : agentSource === 'p1' ? (agentIssuerDisplay || 'PingOne') : 'Agent Client';
  const resultAgentLines = agentSource === 'k8s'
    ? '    App->>Ag: Read k8s SA token\n    Ag-->>App: SA JWT (actor_token)'
    : '    App->>Ag: client_credentials\n    Ag-->>App: actor_token';

  // ── Step 3: Token Exchange (RFC 8693) ─────────────────────────────────────
  const exchangeClientId     = cfg.exchangeClientId;
  const exchangeClientSecret = cfg.exchangeClientSecret;
  const exchangeScope        = cfg.exchangeScope;
  let oboResponse = null, exchangeError = null;
  const exchangeParams = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token: personTokens.access_token,
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    actor_token: agentJwt,
    actor_token_type: agentTokenType,
    client_id: exchangeClientId,
    client_secret: exchangeClientSecret,
    ...(exchangeScope && { scope: exchangeScope }),
  });

  try {
    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: exchangeParams
    });
    const body = await res.json();
    if (!res.ok) exchangeError = JSON.stringify(body, null, 2);
    else oboResponse = body;
  } catch (e) {
    exchangeError = e.message;
  }

  // ── Decode claims for display ──────────────────────────────────────────────
  const personClaims = txDecodeJwt(personTokens.access_token);
  const agentClaims  = txDecodeJwt(agentJwt);
  const oboClaims    = oboResponse ? txDecodeJwt(oboResponse.access_token) : null;

  const agentBadge = agentSource === 'k8s'
    ? '<span class="badge k8s">k8s SA</span>'
    : agentSource === 'p1'
      ? '<span class="badge" style="background:#e8f4fd;color:#1a5276">PingOne CC</span>'
      : '<span class="badge cc">PF CC</span>';
  const agentDesc = agentSource === 'k8s'
    ? 'Kubernetes ServiceAccount projected token'
    : agentSource === 'p1'
      ? `<code>client_credentials</code> grant — ${agentIssuerDisplay || cfg.agentIssuer}`
      : '<code>client_credentials</code> grant — PingFederate';

  // Pretty-print OBO claims with act highlighted
  const oboClaimsHtml = oboClaims
    ? JSON.stringify(oboClaims, null, 2)
        .replace(/"act"\s*:/, '<span class="act-highlight">"act" :</span>')
    : '';

  reply
    .clearCookie('tx_state', { path: '/token-exchange' })
    .type('text/html')
    .send(page('Token Exchange — Result', `
<h1>Token Exchange <em>${exchangeError ? 'Failed' : 'Complete'}</em></h1>
<p class="sub">Three steps ran server-side. All token values below are the <em>decoded JWT payloads</em> — raw token strings are not shown.</p>

<details>
<summary>What happened</summary>
<div class="mermaid">
sequenceDiagram
    actor U as ${ms(personClaims.sub)}
    participant App as Facile App
    participant PF as PingFederate
    participant Ag as ${resultAgentParticipant}

    U->>App: Authorization Code
    App->>PF: auth_code grant
    PF-->>App: subject_token
${resultAgentLines}
    App->>PF: token-exchange<br/>client_id=${ms(exchangeClientId)}
    PF-->>App: OBO Token
    Note over App,PF: act/sub = ${ms(oboClaims && oboClaims.act ? (oboClaims.act.sub || oboClaims.act.client_id || '') : (agentClaims.sub || agentClaims.client_id || ''))}
    App-->>U: Displayed below
</div>
</details>

<div class="card person">
  <div class="label">① Person Token claims — <em>subject_token</em> (obtained via OIDC Authorization Code)</div>
  <pre>${JSON.stringify(personClaims, null, 2)}</pre>
</div>

<div class="card agent">
  <div class="label">② Agent Token claims — <em>actor_token</em> (obtained via ${agentDesc})</div>
  <pre>${JSON.stringify(agentClaims, null, 2)}</pre>
</div>

<div class="card exchange">
  <div class="label">③ Token Exchange Request — POST ${tokenEndpoint}</div>
  <table class="params-table">
    <tr><td>grant_type</td><td><code>urn:ietf:params:oauth:grant-type:token-exchange</code></td></tr>
    <tr><td>subject_token</td><td><code>${txTruncate(personTokens.access_token)}</code> <em>(person access token)</em></td></tr>
    <tr><td>subject_token_type</td><td><code>urn:ietf:params:oauth:token-type:access_token</code></td></tr>
    <tr><td>actor_token</td><td><code>${txTruncate(agentJwt)}</code> <em>(agent ${agentSource === 'k8s' ? 'k8s SA JWT' : 'access token'})</em></td></tr>
    <tr><td>actor_token_type</td><td><code>${agentTokenType}</code></td></tr>
    <tr><td>client_id</td><td><code>${exchangeClientId}</code> <em>(exchange caller — confidential)</em></td></tr>
    ${exchangeScope ? `<tr><td>scope</td><td><code>${exchangeScope}</code></td></tr>` : ''}
  </table>
</div>

${exchangeError ? `
<div class="card error">
  <div class="label">Exchange Error from PF</div>
  <pre>${exchangeError}</pre>
</div>` : `
<div class="card result">
  <div class="label">④ OBO Token claims — the <span class="act-highlight">act</span> claim identifies the agent acting on the person's behalf</div>
  <pre>${oboClaimsHtml}</pre>
  ${oboResponse.issued_token_type ? `<p style="margin:12px 0 0;font-size:12.5px;color:#4c5457">issued_token_type: <code>${oboResponse.issued_token_type}</code></p>` : ''}
</div>`}

<p style="margin-top:24px"><a href="/token-exchange">← Run again</a></p>
`));
});

/******************************************
 * K8S LOG VIEWER — helpers
 * Uses the pod's own ServiceAccount token (already required by the
 * token-exchange demo) to call the Kubernetes API for pod lists and
 * container logs. Requires read-only RBAC: apps/k8s/logs-rbac.yaml
 *****************************************/
import https from "https";

// Standard in-cluster ServiceAccount mount; overridable for tests
const K8S_SA_DIR = process.env.K8S_SA_DIR || "/var/run/secrets/kubernetes.io/serviceaccount";
const K8S_TOKEN_PATH = `${K8S_SA_DIR}/token`;
const K8S_CA_PATH = `${K8S_SA_DIR}/ca.crt`;
const K8S_NS_PATH = `${K8S_SA_DIR}/namespace`;

const k8sInCluster = () =>
  existsSync(K8S_TOKEN_PATH) && !!process.env.KUBERNETES_SERVICE_HOST;

// Read the token per-request (projected SA tokens rotate — don't cache it)
function k8sRequestOptions(apiPath, extraHeaders = {}) {
  return {
    host: process.env.KUBERNETES_SERVICE_HOST,
    port: process.env.KUBERNETES_SERVICE_PORT_HTTPS || 443,
    path: apiPath,
    method: "GET",
    ca: readFileSync(K8S_CA_PATH, "utf8"),
    headers: {
      Authorization: `Bearer ${readFileSync(K8S_TOKEN_PATH, "utf8").trim()}`,
      Accept: "application/json",
      ...extraHeaders,
    },
  };
}

function k8sNamespace() {
  try { return readFileSync(K8S_NS_PATH, "utf8").trim(); } catch (_) {}
  if (process.env.POD_NAMESPACE) return process.env.POD_NAMESPACE;
  try {
    const claims = JSON.parse(
      Buffer.from(readFileSync(K8S_TOKEN_PATH, "utf8").trim().split(".")[1], "base64url").toString()
    );
    return claims?.["kubernetes.io"]?.namespace || "default";
  } catch (_) { return "default"; }
}

// Small JSON GET against the in-cluster API server
function k8sApiGet(apiPath, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.request(k8sRequestOptions(apiPath), (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        if (res.statusCode !== 200) {
          let message = body;
          try { message = JSON.parse(body).message || body; } catch (_) {}
          const err = new Error(`Kubernetes API returned ${res.statusCode}: ${message}`);
          err.statusCode = res.statusCode;
          reject(err);
        } else {
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        }
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Kubernetes API request timed out")));
    req.on("error", reject);
    req.end();
  });
}

// Build (but don't send) a log request — caller attaches handlers and calls .end()
function k8sLogRequest({ pod, container, tailLines, previous, follow }) {
  const qs = new URLSearchParams({ container, timestamps: "true" });
  if (Number.isInteger(tailLines) && tailLines > 0) qs.set("tailLines", String(tailLines));
  if (previous) qs.set("previous", "true");
  if (follow) qs.set("follow", "true");
  return https.request(
    k8sRequestOptions(`/api/v1/namespaces/${k8sNamespace()}/pods/${pod}/log?${qs}`, {
      Accept: "text/plain, */*",
    })
  );
}

const K8S_NAME_RE = /^[a-zA-Z0-9]([a-zA-Z0-9_.-]*[a-zA-Z0-9])?$/;
const parseTailLines = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const validateNames = (pod, container) =>
  typeof pod === "string" && typeof container === "string" &&
  K8S_NAME_RE.test(pod) && K8S_NAME_RE.test(container) &&
  pod.length <= 253 && container.length <= 253;

const NOT_IN_CLUSTER_MSG =
  "Not running inside Kubernetes — no ServiceAccount token found. " +
  "The log viewer only works when the app is deployed into the cluster.";

/******************************************
 * K8S LOG VIEWER — page
 *****************************************/
fastify.get("/logs", (req, reply) => {
  reply.sendFile("logs/index.html");
});

/******************************************
 * K8S LOG VIEWER — pod list
 *****************************************/
fastify.get("/logs/api/pods", async (req, reply) => {
  if (!k8sInCluster()) return reply.code(503).send({ error: NOT_IN_CLUSTER_MSG });
  try {
    const ns = k8sNamespace();
    const data = await k8sApiGet(`/api/v1/namespaces/${ns}/pods`);
    const pods = (data.items || [])
      .map((p) => {
        const statuses = new Map((p.status?.containerStatuses || []).map((s) => [s.name, s]));
        const containers = [
          ...(p.spec?.containers || []).map((c) => ({ name: c.name, init: false })),
          ...(p.spec?.initContainers || []).map((c) => ({ name: c.name, init: true })),
        ].map((c) => {
          const s = statuses.get(c.name);
          let state = "unknown", reason = "";
          if (s?.state?.running) state = "running";
          else if (s?.state?.terminated) {
            state = "terminated";
            reason = s.state.terminated.reason || `exit ${s.state.terminated.exitCode}`;
          } else if (s?.state?.waiting) {
            state = "waiting";
            reason = s.state.waiting.reason || "";
          }
          return { ...c, state, reason, ready: !!s?.ready, restartCount: s?.restartCount || 0 };
        });
        return {
          name: p.metadata?.name,
          phase: p.status?.phase || "Unknown",
          createdAt: p.metadata?.creationTimestamp,
          restarts: containers.reduce((n, c) => n + c.restartCount, 0),
          containers,
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    reply.send({ namespace: ns, pods });
  } catch (e) {
    if (e.statusCode === 403) {
      return reply.code(403).send({
        error:
          "Forbidden — the app's ServiceAccount needs the read-only Role from " +
          "apps/k8s/logs-rbac.yaml (pods get/list + pods/log get in this namespace).",
        detail: e.message,
      });
    }
    reply.code(502).send({ error: e.message });
  }
});

/******************************************
 * K8S LOG VIEWER — one-shot log fetch (follow off)
 *****************************************/
fastify.get("/logs/api/logs", (req, reply) => {
  if (!k8sInCluster()) return reply.code(503).send({ error: NOT_IN_CLUSTER_MSG });
  const { pod, container } = req.query;
  if (!validateNames(pod, container)) {
    return reply.code(400).send({ error: "Invalid pod or container name" });
  }
  const tailLines = parseTailLines(req.query.tailLines);
  const previous = req.query.previous === "true";

  const upstream = k8sLogRequest({ pod, container, tailLines, previous, follow: false });
  upstream.setTimeout(30000, () => upstream.destroy(new Error("Timed out reading logs")));
  req.raw.on("close", () => upstream.destroy());
  upstream.on("error", (e) => {
    if (!reply.raw.headersSent) reply.code(502).send({ error: e.message });
  });
  upstream.on("response", (res) => {
    if (res.statusCode !== 200) {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        let message = body;
        try { message = JSON.parse(body).message || body; } catch (_) {}
        const code = res.statusCode === 403 || res.statusCode === 404 ? res.statusCode : 502;
        if (!reply.raw.headersSent) reply.code(code).send({ error: message });
      });
      return;
    }
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { text += c; });
    res.on("end", () => {
      if (!reply.raw.headersSent) reply.type("text/plain; charset=utf-8").send(text);
    });
  });
  upstream.end();
});

/******************************************
 * K8S LOG VIEWER — SSE stream (follow on)
 * Streams the pod/log API (follow=true) to the browser as server-sent events.
 *****************************************/
fastify.get("/logs/api/stream", (req, reply) => {
  if (!k8sInCluster()) return reply.code(503).send({ error: NOT_IN_CLUSTER_MSG });
  const { pod, container } = req.query;
  if (!validateNames(pod, container)) {
    return reply.code(400).send({ error: "Invalid pod or container name" });
  }
  const tailLines = parseTailLines(req.query.tailLines);
  const previous = req.query.previous === "true";

  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });

  const send = (event, data) => {
    if (!closed) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const upstream = k8sLogRequest({ pod, container, tailLines, previous, follow: true });
  let closed = false;
  const heartbeat = setInterval(() => {
    if (!closed) raw.write(": ping\n\n");
  }, 15000);
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    upstream.destroy();
    raw.end();
  };

  upstream.on("error", (e) => { send("error", { message: e.message }); cleanup(); });
  upstream.on("response", (res) => {
    if (res.statusCode !== 200) {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        let message = body;
        try { message = JSON.parse(body).message || body; } catch (_) {}
        send("error", { message });
        cleanup();
      });
      return;
    }
    res.setEncoding("utf8");
    res.on("data", (chunk) => send("log", { text: chunk }));
    res.on("end", () => { send("done", {}); cleanup(); });
  });

  req.raw.on("close", () => { if (!closed) { closed = true; clearInterval(heartbeat); upstream.destroy(); } });
  upstream.end();
});