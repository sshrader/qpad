'use strict';
// QPAD security profile: reads a token mint from chain and reports facts, a score and a grade.
// Everything here is read-only and checkable by anyone from the chain. rpc(method, params) -> result.
const crypto = require('crypto');

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  let n = 0n; for (const c of s) { const i = ALPHA.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c === '1') out.unshift(0); else break; }
  return Buffer.from(out);
}
function b58encode(buf) {
  let n = 0n; for (const b of buf) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = ALPHA[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = '1' + s; else break; }
  return s;
}

// ed25519 point check: is this 32-byte value a valid public key (on the curve)? Program addresses are not.
const P = (1n << 255n) - 19n;
const pow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; };
const D = (P - 121665n) * pow(121666n, P - 2n, P) % P;
function onCurve(bytes) {
  const b = Buffer.from(bytes); b[31] &= 0x7f;
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  if (y >= P) return false;
  const y2 = y * y % P, u = (y2 - 1n + P) % P, v = (D * y2 + 1n) % P;
  const x2 = u * pow(v, P - 2n, P) % P;
  return x2 === 0n || pow(x2, (P - 1n) / 2n, P) === 1n;
}
function findPda(seeds, programId) {
  const prog = b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256').update(Buffer.concat([...seeds, Buffer.from([bump]), prog, Buffer.from('ProgramDerivedAddress')])).digest();
    if (!onCurve(h)) return b58encode(h);
  }
  throw new Error('no pda');
}

const PROGRAMS = {
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  metadata: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s',
};
const MULTISIG = { SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf: 'Squads v4', SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu: 'Squads v3' };

// What kind of thing holds a key or tokens? Looks at the owner program of that account.
function kindOf(info, vaultProgram) {
  if (!info) return { kind: 'unknown', label: 'account not found on chain' };
  if (info.owner === PROGRAMS.system) return { kind: 'single_key', label: 'one ordinary wallet key' };
  if (vaultProgram && info.owner === vaultProgram) return { kind: 'pq_vault', label: 'a QPAD post-quantum vault' };
  if (MULTISIG[info.owner]) return { kind: 'multisig', label: MULTISIG[info.owner] + ' multisig' };
  return { kind: 'program', label: 'controlled by a program' };
}

// Metaplex metadata account: key, update authority, mint, name, symbol, uri, fee, creators, sale flag, isMutable.
function parseMetadata(buf) {
  try {
    let at = 1; const updateAuthority = b58encode(buf.subarray(at, at + 32)); at += 64;
    const str = () => { const n = buf.readUInt32LE(at); at += 4; const s = buf.subarray(at, at + n).toString('utf8').replace(/\0/g, '').trim(); at += n; return s; };
    const name = str(), symbol = str(); str(); at += 2;
    if (buf[at++] === 1) { const n = buf.readUInt32LE(at); at += 4 + n * 34; }
    at += 1; // primary sale happened
    return { updateAuthority, name: name.slice(0, 40), symbol: symbol.slice(0, 12), isMutable: buf[at] === 1 };
  } catch (e) { return null; }
}

const RISKY_EXT = { permanentDelegate: 'a permanent delegate can move or burn any holder\'s tokens', transferHook: 'a transfer hook can run custom code on every transfer', pausableConfig: 'transfers can be paused', mintCloseAuthority: 'the mint can be closed by an authority' };
const WARN_EXT = { transferFeeConfig: 'a fee is taken on every transfer', defaultAccountState: 'new token accounts may start frozen', nonTransferable: 'tokens cannot be transferred' };

async function profile(rpc, mint, cluster, opts) {
  const vaultProgram = (opts && opts.vaultProgram) || '';
  const info = async (addr, extra) => ((await rpc('getAccountInfo', [addr, Object.assign({ commitment: 'confirmed' }, extra)])) || {}).value || null;
  const mintAcc = await info(mint, { encoding: 'jsonParsed' });
  const parsed = mintAcc && mintAcc.data && mintAcc.data.parsed;
  if (!parsed || parsed.type !== 'mint') throw Object.assign(new Error('That address is not a token mint on ' + cluster + '.'), { user: true });
  const m = parsed.info, supply = BigInt(m.supply), t22 = mintAcc.owner === PROGRAMS.token2022;
  const checks = [];
  const add = (id, label, status, detail, weight) => checks.push({ id, label, status, detail, weight });
  const keys = [];

  // Authorities
  for (const [id, label, who, danger] of [['mint_authority', 'Mint authority', m.mintAuthority, 'More tokens can be created.'], ['freeze_authority', 'Freeze authority', m.freezeAuthority, 'Holder accounts can be frozen.']]) {
    if (!who) { add(id, label, 'pass', 'Revoked. Nobody holds this power.', 20); continue; }
    const k = kindOf(await info(who, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }), vaultProgram);
    keys.push({ role: label, address: who, kind: k.kind, label: k.label });
    add(id, label, k.kind === 'single_key' ? 'fail' : 'warn', danger + ' Held by ' + k.label + (k.kind === 'pq_vault' ? ', so changes need a post-quantum signature.' : '.'), 20);
  }

  // Token-2022 extensions
  const exts = (m.extensions || []).map((e) => e.extension);
  if (t22) {
    const bad = exts.filter((e) => RISKY_EXT[e]), meh = exts.filter((e) => WARN_EXT[e]);
    if (bad.length) add('extensions', 'Token extensions', 'fail', bad.map((e) => RISKY_EXT[e]).join('; ') + '.', 15);
    else if (meh.length) add('extensions', 'Token extensions', 'warn', meh.map((e) => WARN_EXT[e]).join('; ') + '.', 15);
    else add('extensions', 'Token extensions', 'pass', 'Token-2022 mint with no risky extensions.', 15);
  } else add('extensions', 'Token extensions', 'pass', 'Standard SPL token. No extensions.', 15);

  // Metadata
  let meta = null;
  if (!t22) {
    try {
      const pda = findPda([Buffer.from('metadata'), b58decode(PROGRAMS.metadata), b58decode(mint)], PROGRAMS.metadata);
      const acc = await info(pda, { encoding: 'base64' });
      if (acc && acc.data && acc.data[0]) meta = parseMetadata(Buffer.from(acc.data[0], 'base64'));
    } catch (e) { /* leave unknown */ }
  }
  if (!meta) add('metadata', 'Metadata', 'info', 'Name and image data could not be read for this mint.', 0);
  else if (!meta.isMutable) add('metadata', 'Metadata', 'pass', 'Locked. The name and image cannot be changed.', 15);
  else {
    const k = kindOf(await info(meta.updateAuthority, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }), vaultProgram);
    keys.push({ role: 'Metadata update authority', address: meta.updateAuthority, kind: k.kind, label: k.label });
    add('metadata', 'Metadata', 'warn', 'Still editable by ' + k.label + '. The name and image could be changed.', 15);
  }

  // Holder concentration, counting only wallets (pools and curves are held by programs and are shown apart)
  const holders = { wallets: [], programShare: 0, checked: 0 };
  if (supply > 0n) {
    const big = ((await rpc('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }])) || {}).value || [];
    const top = big.slice(0, 10), accs = top.length ? (((await rpc('getMultipleAccounts', [top.map((x) => x.address), { encoding: 'jsonParsed', commitment: 'confirmed' }])) || {}).value || []) : [];
    const owners = accs.map((a) => a && a.data && a.data.parsed && a.data.parsed.info && a.data.parsed.info.owner || null);
    const uniq = [...new Set(owners.filter(Boolean))];
    const ownerAccs = uniq.length ? (((await rpc('getMultipleAccounts', [uniq, { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, commitment: 'confirmed' }])) || {}).value || []) : [];
    const kinds = {}; uniq.forEach((o, i) => { kinds[o] = kindOf(ownerAccs[i], vaultProgram).kind; });
    const share = (x) => Number(BigInt(x.amount) * 10000n / supply) / 100;
    top.forEach((x, i) => {
      const o = owners[i], k = o ? kinds[o] : 'unknown';
      if (k === 'single_key' || k === 'multisig' || k === 'pq_vault') holders.wallets.push({ owner: o, share: share(x) }); else holders.programShare += share(x);
    });
    holders.checked = top.length;
    const w = holders.wallets.map((h) => h.share).sort((a, b) => b - a), top1 = w[0] || 0, top5 = w.slice(0, 5).reduce((a, b) => a + b, 0);
    const d = 'Largest wallet holds ' + top1.toFixed(1) + '%; the five largest hold ' + top5.toFixed(1) + '%.' + (holders.programShare ? ' ' + holders.programShare.toFixed(1) + '% sits in pools or program accounts.' : '');
    add('concentration', 'Holder concentration', top1 > 25 || top5 > 60 ? 'fail' : top1 > 10 || top5 > 40 ? 'warn' : 'pass', d, 30);
  } else add('concentration', 'Holder concentration', 'info', 'No supply yet.', 0);

  // Score and grade. Failed checks lose their full weight, warnings half.
  const total = checks.reduce((s, c) => s + c.weight, 0) || 1;
  const lost = checks.reduce((s, c) => s + (c.status === 'fail' ? c.weight : c.status === 'warn' ? c.weight / 2 : 0), 0);
  const score = Math.round(100 * (1 - lost / total));
  let grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 65 ? 'C' : score >= 50 ? 'D' : 'F';
  const critical = checks.some((c) => c.status === 'fail' && c.id !== 'concentration');
  if (critical && 'AB'.includes(grade)) grade = 'C';

  // Quantum exposure. A Solana address IS the ed25519 public key, so any live key is exposed to a future quantum attacker.
  const level = !keys.length ? 'none' : keys.every((k) => k.kind === 'pq_vault') ? 'pq' : keys.every((k) => k.kind !== 'single_key') ? 'reduced' : 'exposed';
  const quantum = { level, keys, note: level === 'pq' ? 'Every remaining authority sits in a QPAD post-quantum vault, so acting on it needs a hash-based post-quantum signature. The vault is beta and unaudited, and the transaction itself still carries a normal Ed25519 signature.' : level === 'none' ? 'No authority keys remain on this token, so there is no key for an attacker to steal.' : level === 'reduced' ? 'Remaining authorities sit behind a multisig or program. A key is still used somewhere, so this lowers the risk without removing it.' : 'At least one authority is a single ed25519 key. Solana addresses are the public key, so this is exposed to any future quantum attacker. It is a risk indicator, not a failure today.' };

  return { mint, cluster, token: { program: t22 ? 'Token-2022' : 'SPL Token', supply: supply.toString(), decimals: m.decimals, name: meta ? meta.name : '', symbol: meta ? meta.symbol : '' }, checks, score, grade, quantum, holders, at: Date.now() };
}

module.exports = { profile, onCurve, findPda, b58decode, b58encode, parseMetadata, PROGRAMS };
