(function () {
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  fetch('/api/launch-config').then(function (r) { return r.json(); }).then(function (c) { $('net').textContent = c.cluster; $('vnet').value = c.cluster; }).catch(function () {});
  function msg(t, ok) { var m = $('vmsg'); m.textContent = t; m.className = 'msg ' + (ok ? 'ok' : 'err'); }
  function sol(l) { var n = BigInt(l), w = n / 1000000000n, f = String(n % 1000000000n).padStart(9, '0').replace(/0+$/, ''); return w + (f ? '.' + f : '') + ' SOL'; }
  $('vf').onsubmit = function (e) {
    e.preventDefault(); var a = $('vaddr').value.trim(), net = $('vnet').value; $('out').hidden = true;
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) { msg('Enter a vault account address.'); return; }
    msg('Reading the chain...', true); $('vgo').disabled = true;
    fetch('/api/vault?address=' + encodeURIComponent(a) + '&cluster=' + net).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); })
      .then(function (v) {
        msg('', true); var d = $('out'); d.textContent = '';
        [['Balance', sol(v.lamports)], ['Max per withdrawal', sol(v.maxPerWithdrawal)], ['Spendable now', sol(v.spendable)], ['Nonce', v.nonce], ['Current verifying key', v.key], ['Vault id', v.vaultId], ['Layout version', String(v.version)]].forEach(function (p) {
          d.appendChild(el('dt', '', p[0])); var dd = el('dd'); dd.appendChild(el('code', '', p[1])); d.appendChild(dd);
        });
        d.hidden = false;
      }).catch(function (x) { msg(x.message); }).then(function () { $('vgo').disabled = false; });
  };
})();
