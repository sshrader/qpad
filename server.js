'use strict';
// QPAD: a Solana launchpad with a verifiable security profile for every token.
// Public: /api/verify grades any mint from chain data. Admin: launch a coin (Raydium LaunchLab first, pump.fun in round 2).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { profile } = require('./profile.js');
const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const CLUSTER = process.env.CLUSTER === 'mainnet' ? 'mainnet' : 'devnet'; // the network launches happen on
const PROGRAMS = { mainnet: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', devnet: 'DRay6fNdQ5J82H7xV6uq2aV3mNrUZ1J4PgSKsWgptcm6' };
// Raydium's own LaunchLab platform, used until you make your own on /admin and set PLATFORM_ID.
const RAYDIUM_PLATFORM = { mainnet: '4Bu96XjU84XjPDSpveTVf6LYGCkfW5FK7SNkREWcEfV4', devnet: '2Jx4KTDrVSdWNazuGpcA8n3ZLTRGGBDxAWhuKe2Xcj2a' };
const B58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const urlEnv = (n) => { const u = String(process.env[n] || '').trim(); return /^https?:\/\//.test(u) ? u : ''; };
const PUBLIC_RPC = { devnet: 'https://api.devnet.solana.com', mainnet: 'https://api.mainnet-beta.solana.com' };
const rpcFor = (cluster) => cluster === 'devnet' ? (urlEnv('DEVNET_RPC_URL') || PUBLIC_RPC.devnet) : urlEnv('RPC_URL');
const readRpc = (cluster) => rpcFor(cluster) || PUBLIC_RPC[cluster]; // reading is allowed on the public endpoint; launching needs RPC_URL
const RPC_METHODS = new Set(['getLatestBlockhash', 'getBlockHeight', 'getAccountInfo', 'getMultipleAccounts', 'getBalance', 'getSlot', 'simulateTransaction', 'sendTransaction', 'getSignatureStatuses', 'getTransaction', 'getGenesisHash', 'getFeeForMessage', 'getMinimumBalanceForRentExemption', 'getRecentPrioritizationFees', 'getTokenAccountBalance', 'getTokenAccountsByOwner', 'getEpochInfo', 'getVersion']);
const IMG_DIR = path.join(DATA_DIR, 'images'), META_DIR = path.join(DATA_DIR, 'metadata');
fs.mkdirSync(IMG_DIR, { recursive: true }); fs.mkdirSync(META_DIR, { recursive: true });

let state = { coins: [] }; // coins launched here, newest first
try { state = Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))); } catch (e) {}
const save = () => { const t = STATE_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(state)); fs.renameSync(t, STATE_FILE); };

/* ---------- http ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const DIST_LAUNCH = path.join(__dirname, 'dist', 'launch.js');
const STATIC = { '/': 'index.html', '/admin': 'admin.html', '/vault': 'vault.html', '/app.js': 'app.js', '/admin.js': 'admin.js', '/vault.js': 'vault.js', '/site.css': 'site.css' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
function send(res, code, body, headers) {
  const isStr = typeof body === 'string';
  res.writeHead(code, Object.assign({ 'Content-Type': isStr ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store' }, SEC, headers));
  res.end(isStr ? body : JSON.stringify(body));
}
const hits = new Map();
function limited(key, max) { const now = Date.now(), h = (hits.get(key) || []).filter((t) => now - t < 60000); h.push(now); hits.set(key, h); return h.length > max; }
setInterval(() => hits.clear(), 300000).unref();
function body(req, res, max) {
  return new Promise((ok) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > (max || 20000)) { send(res, 413, { error: 'Too big.' }); req.destroy(); ok(null); } else chunks.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch (e) { send(res, 400, { error: 'Bad JSON.' }); ok(null); } });
  });
}
function authed(req, res) {
  const want = String(process.env.ADMIN_TOKEN || '');
  if (want.length < 8) { send(res, 503, { error: 'Admin is off. Set ADMIN_TOKEN (8+ characters) on the server.' }); return false; }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited('adm:' + ip, 30)) { send(res, 429, { error: 'Too many tries. Wait a minute.' }); return false; }
  const got = Buffer.from(String(req.headers['x-admin-token'] || '')), exp = Buffer.from(want);
  if (got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) { send(res, 401, { error: 'Wrong password.' }); return false; }
  return true;
}
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/+$/, '');
  return (String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http') + '://' + req.headers.host;
}
function launchConfig() {
  const own = String(process.env.PLATFORM_ID || '').trim();
  return { cluster: CLUSTER, program: PROGRAMS[CLUSTER], platformId: B58_RE.test(own) ? own : RAYDIUM_PLATFORM[CLUSTER], ownPlatform: B58_RE.test(own), proxy: !!rpcFor(CLUSTER) && (CLUSTER === 'mainnet' || !!urlEnv('DEVNET_RPC_URL')), maxBuy: 10, ai: !!process.env.ANTHROPIC_API_KEY };
}
// Forwards one JSON-RPC call to this site's RPC, so a private RPC address never reaches the browser.
async function rpcProxy(req, res, cluster) {
  const target = cluster === CLUSTER ? rpcFor(cluster) : '';
  if (!target) return send(res, 404, { error: 'No RPC is set up here for ' + cluster + '.' });
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited('rpc:' + ip, 3000)) return send(res, 429, { error: 'Too many requests.' });
  const b = await body(req, res); if (!b) return;
  if (Array.isArray(b) || !RPC_METHODS.has(b.method)) return send(res, 400, { error: 'That call is not allowed.' });
  try {
    const r = await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: b.id == null ? 1 : b.id, method: b.method, params: Array.isArray(b.params) ? b.params : [] }), signal: AbortSignal.timeout(20000) });
    res.writeHead(r.status === 429 ? 429 : 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(await r.text());
  } catch (e) { send(res, 502, { error: 'The RPC did not answer.' }); }
}
// The coin's image and token details, saved on this server so the launch can point at them.
async function metadata(req, res, b) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+\/=]+)$/.exec(String(b.logo || '')), logo = m ? Buffer.from(m[1], 'base64') : null;
  if (!logo || logo.length < 100 || logo.length > 1.3 * 1024 * 1024 || logo.subarray(0, 4).toString('hex') !== '89504e47') return send(res, 400, { error: 'The coin image must be a PNG under 1 MB.' });
  const iw = logo.readUInt32BE(16), ih = logo.readUInt32BE(20);
  if (iw < 64 || ih < 64 || iw > 1024 || ih > 1024) return send(res, 400, { error: 'The coin image must be between 64 and 1024 px.' });
  const name = clean(b.name, 32), symbol = clean(b.symbol, 10), description = clean(b.description, 500);
  if (!name || !/^[A-Za-z0-9._-]{1,10}$/.test(symbol)) return send(res, 400, { error: 'Give the coin a name and a ticker of 1 to 10 letters or digits.' });
  const id = crypto.randomBytes(8).toString('hex'), base = baseUrl(req);
  fs.writeFileSync(path.join(IMG_DIR, id + '.png'), logo);
  fs.writeFileSync(path.join(META_DIR, id + '.json'), JSON.stringify({ name, symbol, description, image: base + '/images/' + id + '.png', external_url: base }, null, 2));
  send(res, 201, { uri: base + '/metadata/' + id + '.json', image: base + '/images/' + id + '.png' });
}
// After the wallet launched the coin: read the transaction from the chain before listing the coin.
async function launched(req, res, b) {
  const mint = clean(b.mint, 44), sig = clean(b.signature, 100), target = rpcFor(CLUSTER);
  if (!B58_RE.test(mint) || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return send(res, 400, { error: 'Missing the coin address or the launch signature.' });
  if (!target) return send(res, 503, { error: 'Set RPC_URL so the server can check the launch.' });
  let tx = null;
  for (let i = 0; i < 6 && !tx; i++) {
    try { const r = await (await fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'json', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }), signal: AbortSignal.timeout(15000) })).json(); tx = r.result; } catch (e) { /* try again */ }
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx || tx.meta.err) return send(res, 400, { error: 'That launch transaction was not found or it failed.' });
  const keys = tx.transaction.message.accountKeys.concat((tx.meta.loadedAddresses || {}).writable || [], (tx.meta.loadedAddresses || {}).readonly || []);
  if (!keys.includes(mint) || !keys.includes(PROGRAMS[CLUSTER])) return send(res, 400, { error: 'That transaction is not a LaunchLab launch of this coin.' });
  const link = CLUSTER === 'mainnet' ? 'https://raydium.io/launchpad/token/?mint=' + mint : 'https://explorer.solana.com/address/' + mint + '?cluster=devnet';
  state.coins = state.coins.filter((c) => c.mint !== mint);
  state.coins.unshift({ name: clean(b.name, 32), symbol: clean(b.symbol, 10).replace(/^\$/, ''), mint, image: /^https:\/\//.test(b.image || '') ? clean(b.image, 300) : '', link, signature: sig, venue: 'launchlab', cluster: CLUSTER, createdAt: Date.now() });
  state.coins = state.coins.slice(0, 200); save(); send(res, 200, { coins: state.coins });
}

/* ---------- security profile ---------- */
const cache = new Map(); // "cluster:mint" -> { at, profile }
async function chainRpc(cluster, method, params) {
  const r = await fetch(readRpc(cluster), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) });
  if (r.status === 429) throw Object.assign(new Error('The network node is busy. Try again in a moment.'), { user: true });
  const j = await r.json(); if (j.error) throw new Error(j.error.message || 'RPC error'); return j.result;
}
const clusterOf = (q) => (q === 'mainnet' || q === 'devnet' ? q : CLUSTER);
async function getProfile(cluster, mint) {
  const key = cluster + ':' + mint, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.profile;
  const p = await (module.exports.profileFn || profile)((m, a) => chainRpc(cluster, m, a), mint, cluster, { vaultProgram: B58_RE.test(process.env.QPAD_VAULT_PROGRAM || '') ? process.env.QPAD_VAULT_PROGRAM : '' });
  cache.set(key, { at: Date.now(), profile: p }); if (cache.size > 500) cache.delete(cache.keys().next().value);
  return p;
}
async function verify(req, res, q) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited('ver:' + ip, 20)) return send(res, 429, { error: 'Too many checks. Wait a minute.' });
  const mint = clean(q.get('mint'), 44), cluster = clusterOf(q.get('cluster'));
  if (!B58_RE.test(mint)) return send(res, 400, { error: 'Enter a token mint address.' });
  try { send(res, 200, await getProfile(cluster, mint)); }
  catch (e) { if (e.user) return send(res, 400, { error: e.message }); console.error(e.message); send(res, 502, { error: 'Could not read the chain right now.' }); }
}
// Plain-language summary. Only the checked facts are sent to the model, never token names or other text from the chain.
function plainSummary(p) {
  const bad = p.checks.filter((c) => c.status === 'fail'), warn = p.checks.filter((c) => c.status === 'warn');
  const lines = ['Grade ' + p.grade + ' (' + p.score + '/100).'];
  if (bad.length) lines.push('Problems: ' + bad.map((c) => c.label + ' - ' + c.detail).join(' '));
  if (warn.length) lines.push('Worth knowing: ' + warn.map((c) => c.label + ' - ' + c.detail).join(' '));
  if (!bad.length && !warn.length) lines.push('All checks passed.');
  lines.push(p.quantum.note);
  return lines.join(' ');
}
async function analyze(req, res, q) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited('ai:' + ip, 6)) return send(res, 429, { error: 'Too many requests. Wait a minute.' });
  const mint = clean(q.get('mint'), 44), cluster = clusterOf(q.get('cluster'));
  if (!B58_RE.test(mint)) return send(res, 400, { error: 'Enter a token mint address.' });
  let p; try { p = await getProfile(cluster, mint); } catch (e) { return send(res, e.user ? 400 : 502, { error: e.user ? e.message : 'Could not read the chain right now.' }); }
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return send(res, 200, { ai: false, text: plainSummary(p) });
  const facts = { grade: p.grade, score: p.score, program: p.token.program, checks: p.checks.map((c) => ({ check: c.id, status: c.status, detail: c.detail })), quantum: { level: p.quantum.level, note: p.quantum.note } };
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 400, system: 'You explain a Solana token security check to a non-expert in 3 to 5 plain sentences. Use only the facts given. Do not give investment advice, do not predict prices, do not say a token is safe or a scam; say what was checked and what it means. State that this is information, not advice.', messages: [{ role: 'user', content: JSON.stringify(facts) }] }) });
    const j = await r.json(), text = j && j.content && j.content[0] && j.content[0].text;
    if (!r.ok || !text) throw new Error('bad reply');
    send(res, 200, { ai: true, text: String(text).slice(0, 1500) });
  } catch (e) { send(res, 200, { ai: false, text: plainSummary(p) }); }
}

// Read-only view of a QPAD vault account (layout: ../VAULT.md and vault/program/src/lib.rs, 91 bytes).
const VAULT_SIZE = 91;
async function vaultInfo(req, res, q) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited('vlt:' + ip, 30)) return send(res, 429, { error: 'Too many checks. Wait a minute.' });
  const address = clean(q.get('address'), 44), cluster = clusterOf(q.get('cluster')), program = process.env.QPAD_VAULT_PROGRAM || '';
  if (!B58_RE.test(address)) return send(res, 400, { error: 'Enter a vault account address.' });
  if (!B58_RE.test(program)) return send(res, 503, { error: 'No vault program is set up on this site yet.' });
  const rpc = module.exports.rpcFn || ((m, a) => chainRpc(cluster, m, a));
  try {
    const r = await rpc('getAccountInfo', [address, { encoding: 'base64' }]), v = r && r.value;
    if (!v) return send(res, 404, { error: 'No account found at that address.' });
    const d = Buffer.from((v.data && v.data[0]) || '', 'base64');
    if (v.owner !== program || d.length !== VAULT_SIZE || d[0] !== 1) return send(res, 400, { error: 'That account is not a QPAD vault.' });
    let floor = 0n; try { floor = BigInt(await rpc('getMinimumBalanceForRentExemption', [VAULT_SIZE])); } catch (e) { /* leave 0 */ }
    const lamports = BigInt(v.lamports), max = d.readBigUInt64LE(83), room = lamports > floor ? lamports - floor : 0n;
    send(res, 200, { address, cluster, version: d[0], vaultId: d.subarray(2, 34).toString('hex'), nonce: d.readBigUInt64LE(34).toString(), key: d.subarray(42, 83).toString('hex'), maxPerWithdrawal: max.toString(), lamports: lamports.toString(), spendable: (room < max ? room : max).toString() });
  } catch (e) { if (e.user) return send(res, 400, { error: e.message }); console.error(e.message); send(res, 502, { error: 'Could not read the chain right now.' }); }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true });
    if (req.method === 'GET' && p === '/api/launch-config') return send(res, 200, launchConfig());
    if (req.method === 'GET' && p === '/api/verify') return await verify(req, res, url.searchParams);
    if (req.method === 'GET' && p === '/api/analyze') return await analyze(req, res, url.searchParams);
    if (req.method === 'GET' && p === '/api/vault') return await vaultInfo(req, res, url.searchParams);
    if (req.method === 'GET' && p === '/api/coins') return send(res, 200, { coins: state.coins.slice(0, 50) });
    { const m = /^\/api\/rpc\/(mainnet|devnet)$/.exec(p); if (m && req.method === 'POST') return await rpcProxy(req, res, m[1]); }
    if (req.method === 'POST' && p.startsWith('/api/admin/')) {
      if (!authed(req, res)) return;
      const b = await body(req, res, p === '/api/admin/metadata' ? 2 * 1024 * 1024 : 20000); if (!b) return;
      if (p === '/api/admin/check') return send(res, 200, { ok: true });
      if (p === '/api/admin/metadata') return await metadata(req, res, b);
      if (p === '/api/admin/launched') return await launched(req, res, b);
      if (p === '/api/admin/remove') { state.coins = state.coins.filter((c) => c.mint !== clean(b.mint, 44)); save(); return send(res, 200, { coins: state.coins }); }
      return send(res, 404, { error: 'Not found.' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    if (p === '/launch.js') { if (!fs.existsSync(DIST_LAUNCH)) return send(res, 404, 'Not built yet. Run npm run build.'); res.writeHead(200, { 'Content-Type': TYPES['.js'], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }); return res.end(fs.readFileSync(DIST_LAUNCH)); }
    { const mm = /^\/(metadata\/([a-f0-9]{16})\.json|images\/([a-f0-9]{16})\.png)$/.exec(p);
      if (mm) { const f = mm[2] ? path.join(META_DIR, mm[2] + '.json') : path.join(IMG_DIR, mm[3] + '.png'); try { const d = fs.readFileSync(f); res.writeHead(200, { 'Content-Type': mm[2] ? 'application/json; charset=utf-8' : 'image/png', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' }); return res.end(d); } catch (e) { return send(res, 404, 'Not found'); } } }
    const f = STATIC[p];
    if (f) { const extra = p === '/admin' ? { 'X-Robots-Tag': 'noindex' } : {}; res.writeHead(200, Object.assign({ 'Content-Type': TYPES[path.extname(f)], 'Cache-Control': 'no-cache' }, SEC, extra)); return res.end(fs.readFileSync(path.join(__dirname, f))); }
    send(res, 404, 'Not found');
  } catch (e) { console.error(e); send(res, 500, { error: 'Something went wrong.' }); }
});
if (require.main === module) server.listen(PORT, '0.0.0.0', () => console.log('QPAD on ' + PORT + ' (' + CLUSTER + ')'));
module.exports = server;
