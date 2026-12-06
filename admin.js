(function () {
  var $ = function (id) { return document.getElementById(id); }, tok = '', cfg = null, pubkey = '', logo = null;
  function say(id, t, ok) { var m = $(id); m.textContent = t || ''; m.className = 'msg ' + (ok ? 'ok' : 'err'); }
  function api(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': tok }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); });
  }
  $('signin').onclick = function () { tok = $('tok').value; api('/api/admin/check').then(function () { say('m0', 'Signed in.', true); $('panel').hidden = false; }).catch(function (e) { say('m0', e.message); }); };

  /* ---------- launch the coin ---------- */
  function phantom() { var p = window.phantom && window.phantom.solana; return p && p.isPhantom ? p : (window.solana && window.solana.isPhantom ? window.solana : null); }
  fetch('/api/launch-config').then(function (r) { return r.json(); }).then(function (c) {
    cfg = c; window.CP_DEVNET_PROXY = !!c.proxy && c.cluster === 'devnet';
    $('net').textContent = 'Network: Solana ' + (c.cluster === 'mainnet' ? 'MAINNET (real SOL)' : 'devnet (free test SOL)') + '. Platform: ' + (c.ownPlatform ? 'your own' : "Raydium's default (no platform fee for you)") + '.';
  });
  function wnote(t, ok) { var w = $('wlabel'); w.textContent = t; w.style.color = ok ? '#7ee787' : '#ff8a80'; }
  $('wallet').onclick = function () {
    var p = phantom();
    if (!p) { wnote('Phantom was not found in this browser. Open this page in Chrome, Brave or Edge with the Phantom extension installed and unlocked (phantom.app), not in an embedded or preview browser.'); return; }
    wnote('Check Phantom: approve the connection request...', true);
    p.connect().then(function (r) { pubkey = r.publicKey.toString(); wnote('Connected: ' + pubkey.slice(0, 4) + '...' + pubkey.slice(-4), true); }).catch(function (e) { wnote(e && e.code === 4001 ? 'The connection was declined.' : 'Could not connect: ' + ((e && e.message) || 'unknown error') + '. Unlock Phantom and try again.'); });
  };
  $('limg').onchange = function () {
    var f = this.files && this.files[0]; logo = null; $('lthumb').style.display = 'none'; if (!f) return;
    if (f.size > 8 * 1024 * 1024) { say('m1', 'That image is over 8 MB.'); return; }
    var u = URL.createObjectURL(f), im = new Image();
    im.onload = function () { URL.revokeObjectURL(u); if (im.width < 64 || im.height < 64) { say('m1', 'The image needs to be at least 64 px.'); return; }
      var d = null; [512, 384, 256].some(function (px) { var c = document.createElement('canvas'); c.width = c.height = px; var x = c.getContext('2d'), s = Math.min(im.width, im.height); x.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, px, px); d = c.toDataURL('image/png'); return d.length < 1.4 * 1024 * 1024; });
      logo = d; $('lthumb').src = d; $('lthumb').style.display = 'inline-block'; say('m1', ''); };
    im.onerror = function () { say('m1', 'That file could not be read as an image.'); }; im.src = u;
  };
  function stepper(box) { return function (t) { var d = document.createElement('div'); d.textContent = t + '...'; box.appendChild(d); return function (st, detail, href) { d.className = st === 'run' ? '' : st; d.textContent = t + (detail ? ': ' + detail : ''); if (href && /^https:\/\//.test(href)) { var a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = ' view'; d.appendChild(a); } }; }; }
  $('launch').onclick = async function () {
    var btn = this, L = window.QpadLaunch; $('llog').textContent = '';
    if (!L) { say('m1', 'The launch code is not built yet. On Railway the build runs npm run build; check the deploy log.'); return; }
    if (!cfg) { say('m1', 'Still loading the network settings. Try again in a moment.'); return; }
    var name = $('lname').value.trim(), symbol = $('lsymbol').value.trim().replace(/^\$/, ''), buy = $('lbuy').value.trim();
    if (!name || !/^[A-Za-z0-9._-]{1,10}$/.test(symbol)) { say('m1', 'Give the coin a name and a ticker of 1 to 10 letters or digits.'); return; }
    if (!/^\d{1,2}(\.\d{1,3})?$/.test(buy) || +buy > cfg.maxBuy) { say('m1', 'The first buy must be from 0 to ' + cfg.maxBuy + ' SOL.'); return; }
    if (!logo) { say('m1', 'Choose a coin image.'); return; }
    if (!pubkey) { say('m1', 'Connect Phantom first.'); return; }
    if (cfg.cluster === 'mainnet' && !confirm('This launches a real coin on MAINNET and spends real SOL (' + buy + ' SOL plus fees). Continue?')) return;
    btn.disabled = true; say('m1', ''); var step = stepper($('llog'));
    try {
      var d = step('Saving the coin details'), md = await api('/api/admin/metadata', { logo: logo, name: name, symbol: symbol, description: $('ldesc').value }); d('ok', 'saved');
      var res = await L.launchBatch({ venue: 'launchlab', cluster: cfg.cluster, wallet: phantom(), user: pubkey, programId: cfg.program, platformId: cfg.platformId, coins: [{ id: '1', name: name, symbol: symbol, uri: md.uri, buySol: +buy }] }, step);
      var r = res[0]; if (!r.ok) throw new Error(r.error || 'The launch did not go through.');
      var d2 = step('Listing the coin on QPAD'); await api('/api/admin/launched', { mint: r.mint, signature: r.signature, name: name, symbol: symbol, image: md.image }); d2('ok', r.mint);
      say('m1', 'Launched! Check its security profile on the home page.' + (r.buyError ? ' Note: your first buy failed: ' + r.buyError : ''), true);
    } catch (e) { say('m1', e.message || String(e)); } finally { btn.disabled = false; }
  };
})();
