(function () {
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var short = function (a) { return a.slice(0, 4) + '...' + a.slice(-4); };
  fetch('/api/launch-config').then(function (r) { return r.json(); }).then(function (c) { $('net').textContent = c.cluster; $('vnet').value = c.cluster; }).catch(function () {});
  var cur = null;
  $('vf').onsubmit = function (e) {
    e.preventDefault(); var mint = $('vmint').value.trim(), net = $('vnet').value; $('result').hidden = true; $('ai').textContent = '';
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { msg('Enter a token mint address.'); return; }
    msg('Reading the chain...', true); $('vgo').disabled = true;
    fetch('/api/verify?mint=' + encodeURIComponent(mint) + '&cluster=' + net).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
      .then(function (p) { cur = { mint: mint, net: net }; msg('', true); show(p); }).catch(function (x) { msg(x.message); }).then(function () { $('vgo').disabled = false; });
  };
  function msg(t, ok) { var m = $('vmsg'); m.textContent = t; m.className = 'msg ' + (ok ? 'ok' : 'err'); }
  function show(p) {
    $('result').hidden = false; var g = $('gl'); g.textContent = p.grade; g.className = 'gl g' + p.grade;
    $('gname').textContent = (p.token.name ? p.token.name + (p.token.symbol ? ' ($' + p.token.symbol + ')' : '') : short(p.mint)) + ' - ' + p.score + '/100';
    $('gsub').textContent = p.token.program + ', ' + p.cluster;
    var box = $('checks'); box.textContent = '';
    p.checks.forEach(function (c) { var r = el('div', 'chk'), t = el('div'); r.appendChild(el('span', 'dot ' + c.status)); t.appendChild(el('b', '', c.label)); t.appendChild(el('div', 'mut', c.detail)); r.appendChild(t); box.appendChild(r); });
    $('qlevel').textContent = { none: 'none (no live keys)', pq: 'post-quantum vault (beta)', reduced: 'reduced', exposed: 'exposed' }[p.quantum.level]; $('qnote').textContent = p.quantum.note;
    var k = $('qkeys'); k.textContent = ''; p.quantum.keys.forEach(function (x) { var d = el('div', 'mut', x.role + ': '); d.appendChild(el('code', '', short(x.address))); d.appendChild(document.createTextNode(' ' + x.label)); k.appendChild(d); });
  }
  $('explain').onclick = function () {
    if (!cur) return; $('ai').textContent = 'Thinking...';
    fetch('/api/analyze?mint=' + encodeURIComponent(cur.mint) + '&cluster=' + cur.net).then(function (r) { return r.json(); }).then(function (j) { $('ai').textContent = (j.text || j.error || '') + (j.ai ? ' (AI-written summary of the checks above)' : ''); }).catch(function () { $('ai').textContent = 'Could not explain right now.'; });
  };
  fetch('/api/coins').then(function (r) { return r.json(); }).then(function (j) {
    if (!j.coins || !j.coins.length) return; var box = $('coins'); box.textContent = '';
    j.coins.forEach(function (c) {
      var r = el('div', 'coin'); if (/^https:\/\//.test(c.image || '')) { var im = el('img'); im.src = c.image; im.alt = ''; r.appendChild(im); }
      var n = el('div', 'n'); n.appendChild(el('b', '', c.name + ' ($' + c.symbol + ')')); n.appendChild(el('code', '', c.mint)); r.appendChild(n);
      var b = el('button', 'btn alt', 'Check'); b.type = 'button'; b.onclick = function () { $('vmint').value = c.mint; $('vnet').value = c.cluster; $('vf').dispatchEvent(new Event('submit', { cancelable: true })); $('verify').scrollIntoView(); }; r.appendChild(b);
      if (/^https:\/\//.test(c.link || '')) { var a = el('a', 'btn', 'Trade'); a.href = c.link; a.target = '_blank'; a.rel = 'noopener noreferrer'; r.appendChild(a); }
      box.appendChild(r);
    });
  }).catch(function () {});
})();
