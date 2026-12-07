'use strict';
const assert = require('assert'), http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'qpad-')); process.env.ADMIN_TOKEN = 'test-admin-pass'; process.env.CLUSTER = 'devnet';
const P = require('../profile.js'), server = require('../server.js');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '-', e.message); } };

/* ---- a fake chain ---- */
const key = () => P.b58encode(crypto.randomBytes(32));
const MINT = key(), AUTH = key(), WALLET_A = key(), WALLET_B = key(), POOL_OWNER = key(), META_UPD = key();
const accounts = {};
const set = (addr, owner, extra) => { accounts[addr] = Object.assign({ owner, data: ['', 'base64'] }, extra || {}); };
function metadataBuf({ mutable, upd }) {
  const s = (x) => { const b = Buffer.from(x); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
  return Buffer.concat([Buffer.from([4]), P.b58decode(upd), P.b58decode(MINT), s('Quantum Coin'), s('QC'), s('https://x'), Buffer.from([0, 0]), Buffer.from([0]), Buffer.from([0]), Buffer.from([mutable ? 1 : 0]), Buffer.from([0])]);
}
function build(o) {
  for (const k of Object.keys(accounts)) delete accounts[k];
  accounts[MINT] = { owner: o.t22 ? P.PROGRAMS.token2022 : P.PROGRAMS.token, data: { parsed: { type: 'mint', info: { supply: '1000000', decimals: 6, mintAuthority: o.mintAuth || null, freezeAuthority: null, extensions: (o.ext || []).map((e) => ({ extension: e })) } } } };
  set(AUTH, P.PROGRAMS.system); set(META_UPD, P.PROGRAMS.system); set(WALLET_A, P.PROGRAMS.system); set(WALLET_B, P.PROGRAMS.system); set(POOL_OWNER, 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj');
  const pda = P.findPda([Buffer.from('metadata'), P.b58decode(P.PROGRAMS.metadata), P.b58decode(MINT)], P.PROGRAMS.metadata);
  if (!o.t22) accounts[pda] = { owner: P.PROGRAMS.metadata, data: [metadataBuf({ mutable: o.metaMutable, upd: META_UPD }).toString('base64'), 'base64'] };
  const ta = (owner) => { const a = key(); accounts[a] = { owner: P.PROGRAMS.token, data: { parsed: { info: { owner } } } }; return a; };
  o.holders.forEach((h) => { h.addr = ta(h.owner); });
  return o.holders;
}
const rpc = (holders) => async (method, params) => {
  if (method === 'getAccountInfo') { const a = accounts[params[0]]; return { value: a || null }; }
  if (method === 'getMultipleAccounts') return { value: params[0].map((x) => accounts[x] || null) };
  if (method === 'getTokenLargestAccounts') return { value: holders.map((h) => ({ address: h.addr, amount: String(h.amount) })) };
  throw new Error('unexpected ' + method);
};
const req = (method, url, body, headers) => new Promise((ok, bad) => {
  const s = server.listen(0, () => {
    const r = http.request({ port: s.address().port, method, path: url, headers: Object.assign({ 'Content-Type': 'application/json' }, headers) }, (res) => { let d = ''; res.on('data', (c) => d += c); res.on('end', () => { s.close(); let j = null; try { j = JSON.parse(d); } catch (e) {} ok({ status: res.statusCode, json: j, text: d }); }); });
    r.on('error', bad); if (body) r.write(JSON.stringify(body)); r.end();
  });
});

(async () => {
  await t('curve check: real ed25519 key is on the curve, a PDA is not', () => {
    const raw = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
    assert(P.onCurve(raw));
    const pda = P.findPda([Buffer.from('x')], P.PROGRAMS.token); assert(!P.onCurve(P.b58decode(pda)));
  });
  await t('base58 round trips', () => { const b = crypto.randomBytes(32); assert.strictEqual(P.b58decode(P.b58encode(b)).compare(b), 0); });

  await t('sealed token with spread holders grades A and shows no quantum exposure', async () => {
    const h = build({ holders: [{ owner: POOL_OWNER, amount: 600000 }, { owner: WALLET_A, amount: 60000 }, { owner: WALLET_B, amount: 50000 }] });
    const p = await P.profile(rpc(h), MINT, 'devnet').catch((e) => { throw e; });
    // metadata is mutable=false here
    assert.strictEqual(p.grade, 'A', JSON.stringify(p.checks)); assert.strictEqual(p.quantum.level, 'none'); assert.strictEqual(p.token.name, 'Quantum Coin');
    assert(p.holders.programShare >= 59.9);
  });
  await t('single-key mint authority is a critical failure: grade capped at C, exposed', async () => {
    const h = build({ mintAuth: AUTH, holders: [{ owner: WALLET_A, amount: 50000 }] });
    const p = await P.profile(rpc(h), MINT, 'devnet');
    assert.strictEqual(p.checks.find((c) => c.id === 'mint_authority').status, 'fail'); assert('CDF'.includes(p.grade)); assert.strictEqual(p.quantum.level, 'exposed');
  });
  await t('mutable metadata warns and lists its update authority', async () => {
    const h = build({ metaMutable: true, holders: [{ owner: WALLET_A, amount: 50000 }] });
    const p = await P.profile(rpc(h), MINT, 'devnet');
    assert.strictEqual(p.checks.find((c) => c.id === 'metadata').status, 'warn'); assert(p.quantum.keys.some((k) => k.role === 'Metadata update authority' && k.address === META_UPD));
  });
  await t('one wallet holding 40% fails concentration', async () => {
    const h = build({ holders: [{ owner: WALLET_A, amount: 400000 }, { owner: WALLET_B, amount: 10000 }] });
    const p = await P.profile(rpc(h), MINT, 'devnet'); assert.strictEqual(p.checks.find((c) => c.id === 'concentration').status, 'fail');
  });
  await t('authority held by a QPAD vault shows as a post-quantum vault, not a failure', async () => {
    const VP = key(); const h = build({ mintAuth: AUTH, holders: [{ owner: WALLET_A, amount: 50000 }] }); set(AUTH, VP);
    const p = await P.profile(rpc(h), MINT, 'devnet', { vaultProgram: VP });
    assert.strictEqual(p.checks.find((c) => c.id === 'mint_authority').status, 'warn'); assert.strictEqual(p.quantum.level, 'pq');
    const q = await P.profile(rpc(h), MINT, 'devnet'); assert.strictEqual(q.quantum.level, 'reduced'); // unknown program without the setting
  });
  await t('Token-2022 permanent delegate fails', async () => {
    const h = build({ t22: true, ext: ['permanentDelegate'], holders: [{ owner: WALLET_A, amount: 1000 }] });
    const p = await P.profile(rpc(h), MINT, 'devnet'); assert.strictEqual(p.checks.find((c) => c.id === 'extensions').status, 'fail');
  });
  await t('an address that is not a mint is refused', async () => {
    build({ holders: [] }); const bad = key(); accounts[bad] = { owner: P.PROGRAMS.system, data: ['', 'base64'] };
    await assert.rejects(P.profile(rpc([]), bad, 'devnet'), /not a token mint/);
  });

  server.profileFn = async (rp, mint, cluster) => { if (mint === MINT) { const h = build({ holders: [{ owner: WALLET_A, amount: 50000 }] }); return P.profile(rpc(h), mint, cluster); } throw Object.assign(new Error('That address is not a token mint on ' + cluster + '.'), { user: true }); };
  await t('GET /api/verify returns a profile; bad input is a clean 400', async () => {
    const ok = await req('GET', '/api/verify?mint=' + MINT + '&cluster=devnet'); assert.strictEqual(ok.status, 200); assert(ok.json.grade && ok.json.checks.length >= 4);
    assert.strictEqual((await req('GET', '/api/verify?mint=nope')).status, 400);
    const nm = await req('GET', '/api/verify?mint=' + key()); assert.strictEqual(nm.status, 400);
  });
  await t('GET /api/analyze falls back to a plain summary without an AI key', async () => {
    delete process.env.ANTHROPIC_API_KEY; const r = await req('GET', '/api/analyze?mint=' + MINT + '&cluster=devnet');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.ai, false); assert(/Grade/.test(r.json.text));
  });
  await t('static pages and config', async () => {
    for (const p of ['/', '/admin', '/vault', '/app.js', '/admin.js', '/vault.js', '/site.css']) assert.strictEqual((await req('GET', p)).status, 200, p);
    assert.strictEqual((await req('GET', '/api/health')).status, 200);
    const c = await req('GET', '/api/launch-config'); assert.strictEqual(c.json.cluster, 'devnet'); assert(c.json.program);
    assert.strictEqual((await req('GET', '/api/coins')).json.coins.length, 0);
  });
  await t('vault lookup reads a QPAD vault and refuses anything else', async () => {
    const prog = key(), vaultAddr = key(), other = key(); process.env.QPAD_VAULT_PROGRAM = prog;
    const d = Buffer.alloc(91); d[0] = 1; d.writeBigUInt64LE(7n, 34); d.fill(0xab, 42, 83); d.writeBigUInt64LE(2000000000n, 83);
    server.rpcFn = async (m, a) => m === 'getMinimumBalanceForRentExemption' ? 1000000 : { value: a[0] === vaultAddr ? { owner: prog, lamports: 5000000000, data: [d.toString('base64'), 'base64'] } : a[0] === other ? { owner: P.PROGRAMS.system, lamports: 1, data: ['', 'base64'] } : null };
    const ok = await req('GET', '/api/vault?cluster=devnet&address=' + vaultAddr);
    assert.strictEqual(ok.status, 200); assert.strictEqual(ok.json.nonce, '7'); assert.strictEqual(ok.json.key.length, 82); assert.strictEqual(ok.json.spendable, '2000000000');
    assert.strictEqual((await req('GET', '/api/vault?cluster=devnet&address=' + other)).status, 400);
    assert.strictEqual((await req('GET', '/api/vault?cluster=devnet&address=' + key())).status, 404);
    assert.strictEqual((await req('GET', '/api/vault?address=bad')).status, 400);
    delete process.env.QPAD_VAULT_PROGRAM; assert.strictEqual((await req('GET', '/api/vault?cluster=devnet&address=' + vaultAddr)).status, 503);
    delete server.rpcFn;
  });
  await t('admin is password protected', async () => {
    assert.strictEqual((await req('POST', '/api/admin/check', {})).status, 401);
    assert.strictEqual((await req('POST', '/api/admin/check', {}, { 'X-Admin-Token': 'test-admin-pass' })).status, 200);
  });
  await t('a launch with a bad mint is refused', async () => {
    const r = await req('POST', '/api/admin/launched', { mint: 'x', signature: 'y' }, { 'X-Admin-Token': 'test-admin-pass' }); assert.strictEqual(r.status, 400);
  });
  await t('metadata save accepts a real PNG', async () => {
    const zlib = require('zlib'), w = 128, raw = Buffer.alloc((w * 3 + 1) * w); crypto.randomFillSync(raw); for (let y = 0; y < w; y++) raw[y * (w * 3 + 1)] = 0;
    const crc = (b) => { let c, n, s = 0xffffffff; for (n = 0; n < b.length; n++) { c = (s ^ b[n]) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; s = (s >>> 8) ^ c; } return (s ^ 0xffffffff) >>> 0; };
    const ch = (ty, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(ty), d]), c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(w, 4); ihdr[8] = 8; ihdr[9] = 2;
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ch('IHDR', ihdr), ch('IDAT', zlib.deflateSync(raw)), ch('IEND', Buffer.alloc(0))]);
    const r = await req('POST', '/api/admin/metadata', { logo: 'data:image/png;base64,' + png.toString('base64'), name: 'Q', symbol: 'QQ', description: 'd' }, { 'X-Admin-Token': 'test-admin-pass' });
    assert.strictEqual(r.status, 201, r.text); assert.strictEqual((await req('GET', new URL(r.json.uri).pathname)).status, 200);
  });
  console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})();
