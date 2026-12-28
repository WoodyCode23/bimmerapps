'use strict';
/**
 * phone_page.js - the one page the car serves to the phone: HTML, CSS and script in a single string, no external
 * requests, dark theme, written for iPhone Safari. It holds no clip data: the list comes from /api/clips after the
 * code is entered. Everything the script shows is set with textContent, never as markup.
 */

const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Dashcam clips</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:20px 16px 60px;background:#0b0b0e;color:#f2f2f4;font:17px/1.4 -apple-system,system-ui,sans-serif;-webkit-text-size-adjust:100%}
h1{font-size:22px;margin:0 0 6px}
p{color:#c9cad0;margin:6px 0}
.dim{color:#9a9ca6;font-size:15px}
input[type=text]{width:100%;padding:16px;font-size:28px;letter-spacing:.35em;text-align:center;border-radius:12px;border:1px solid #444;background:#16161b;color:#fff}
button,.btn{display:inline-block;padding:13px 16px;font-size:17px;font-weight:700;border:0;border-radius:10px;background:#ff1f3d;color:#fff;text-decoration:none;-webkit-appearance:none}
button.alt{background:#2a2a33}
button:disabled{opacity:.5}
.err{color:#ff6b6b}
.top{display:flex;gap:10px;align-items:center;justify-content:space-between;margin:10px 0 14px;flex-wrap:wrap}
.card{background:#16161b;border-radius:14px;padding:12px;margin:0 0 14px;display:flex;gap:12px;flex-wrap:wrap}
.thumb{width:160px;height:120px;border-radius:8px;background:#222229;object-fit:cover;flex:none}
.body{flex:1;min-width:150px}
.when{font-weight:700;font-size:18px}
.tag{display:inline-block;margin-left:6px;padding:1px 8px;border-radius:99px;background:#ffd34d;color:#222;font-size:13px;font-weight:700;vertical-align:middle}
.row{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;align-items:center}
.st{color:#9a9ca6;font-size:15px;margin-top:6px;min-height:20px}
video{width:100%;margin-top:10px;border-radius:8px;background:#000}
label{display:flex;align-items:center;gap:6px;font-size:15px;color:#c9cad0}
input[type=checkbox]{width:22px;height:22px}
</style></head><body>
<div id="login" hidden>
<h1>Dashcam clips</h1>
<p>Type the 6 digit code shown on the car's screen.</p>
<input id="code" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="off" autofocus>
<p><button id="go">Open</button></p>
<p id="lerr" class="err"></p>
</div>
<div id="app" hidden>
<h1>Dashcam clips</h1>
<p class="dim">Newest first. This page only reads: it cannot delete or change anything on the car.</p>
<div class="top"><span id="count" class="dim"></span><span><button id="many" class="alt" disabled>Download selected</button> <button id="again" class="alt">Refresh</button></span></div>
<div id="list"></div>
</div>
<div id="gone" hidden><h1>The car closed this page</h1><p>Open "Send clips to my phone" on the car's screen again to get a new code.</p></div>
<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var clips = [], sel = {};
  function show(which) { ['login', 'app', 'gone'].forEach(function (k) { $(k).hidden = k !== which; }); }
  function mk(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function api(path) {
    return fetch(path, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (r.status === 401) { show('login'); throw new Error('login'); }
      return r.json().then(function (j) { j._status = r.status; return j; });
    }, function () { show('gone'); throw new Error('gone'); });
  }
  function size(b) { return b >= 1048576 ? Math.round(b / 1048576) + ' MB' : Math.round(b / 1024) + ' KB'; }
  function len(s) { return s ? (s >= 60 ? Math.floor(s / 60) + ' min ' + (s % 60 ? s % 60 + ' s' : '') : s + ' s') : ''; }
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function prepare(c, st) {
    return new Promise(function (resolve, reject) {
      (function poll() {
        api('/api/prepare?clip=' + encodeURIComponent(c.name)).then(function (j) {
          if (j.state === 'ready') { st.textContent = ''; resolve(j); return; }
          if (j.state === 'error') { st.textContent = j.error || 'Could not prepare this clip'; st.className = 'st err'; reject(new Error(j.error)); return; }
          st.className = 'st';
          st.textContent = j.state === 'queued' ? 'Waiting for the car to finish another clip...' : 'The car is preparing the video: ' + (j.pct || 0) + '%';
          setTimeout(poll, 800);
        }).catch(reject);
      })();
    });
  }
  function save(c) {
    var a = document.createElement('a');
    a.href = '/clip/' + encodeURIComponent(c.name) + '.mp4?dl=1';
    a.download = '';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  function card(c) {
    var d = mk('div', 'card');
    if (c.thumb) { var im = mk('img', 'thumb'); im.src = '/thumb/' + encodeURIComponent(c.name) + '.jpg'; im.alt = ''; im.loading = 'lazy'; d.appendChild(im); }
    else d.appendChild(mk('div', 'thumb'));
    var b = mk('div', 'body'); d.appendChild(b);
    var w = mk('div', 'when', c.date + '  ' + c.time); if (c.highlight) w.appendChild(mk('span', 'tag', 'Highlight')); if (c.crash) w.appendChild(mk('span', 'tag', 'Crash'));
    b.appendChild(w);
    b.appendChild(mk('div', 'dim', [len(c.seconds), size(c.bytes), c.where.join(' + ').replace('car', 'on the car').replace('usb', 'on the USB stick')].filter(Boolean).join('  -  ')));
    var row = mk('div', 'row'); b.appendChild(row);
    var st = mk('div', 'st'); b.appendChild(st);
    var dl = mk('button', '', 'Download MP4'), pl = mk('button', 'alt', 'Play');
    var lab = mk('label'), cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!sel[c.name];
    cb.onchange = function () { if (cb.checked) sel[c.name] = c; else delete sel[c.name]; $('many').disabled = !Object.keys(sel).length; $('many').textContent = 'Download selected' + (Object.keys(sel).length ? ' (' + Object.keys(sel).length + ')' : ''); };
    lab.appendChild(cb); lab.appendChild(document.createTextNode('Select'));
    row.appendChild(dl); row.appendChild(pl); row.appendChild(lab);
    c._st = st; c._btns = [dl, pl];
    dl.onclick = function () { dl.disabled = true; prepare(c, st).then(function () { save(c); st.textContent = 'Sent to your phone: see its downloads'; }).catch(function () {}).then(function () { dl.disabled = false; }); };
    pl.onclick = function () {
      var old = d.querySelector('video'); if (old) { old.pause(); old.parentNode.removeChild(old); return; }
      pl.disabled = true;
      prepare(c, st).then(function () {
        var v = document.createElement('video'); v.controls = true; v.setAttribute('playsinline', ''); v.preload = 'metadata';
        v.src = '/clip/' + encodeURIComponent(c.name) + '.mp4'; b.appendChild(v); v.play().catch(function () {});
      }).catch(function () {}).then(function () { pl.disabled = false; });
    };
    return d;
  }
  function load() {
    api('/api/clips').then(function (j) {
      clips = j.clips || []; show('app');
      $('count').textContent = clips.length ? clips.length + ' clips' : 'No clips found on the car or the USB stick';
      var l = $('list'); l.textContent = ''; clips.forEach(function (c) { l.appendChild(card(c)); });
    }).catch(function () {});
  }
  $('again').onclick = load;
  $('many').onclick = function () {
    var todo = Object.keys(sel).sort().reverse().map(function (k) { return sel[k]; });
    $('many').disabled = true;
    var p = Promise.resolve();
    todo.forEach(function (c) {
      p = p.then(function () { return prepare(c, c._st).then(function () { save(c); c._st.textContent = 'Sent to your phone: see its downloads'; return wait(2500); }); }).catch(function () {});
    });
    p.then(function () { $('many').disabled = !Object.keys(sel).length; });
  };
  function login() {
    var v = $('code').value.replace(/\\D/g, '');
    $('lerr').textContent = '';
    fetch('/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: v }) }).then(function (r) {
      return r.json().then(function (j) {
        if (r.ok) { $('code').value = ''; load(); return; }
        if (j.closed) { show('gone'); return; }
        $('lerr').textContent = 'That is not the code' + (typeof j.left === 'number' ? ' (' + j.left + ' tries left)' : '');
      });
    }, function () { show('gone'); });
  }
  $('go').onclick = login;
  $('code').onkeydown = function (e) { if (e.key === 'Enter') login(); };
  fetch('/api/clips', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { if (r.ok) load(); else show('login'); }, function () { show('gone'); });
})();
</script></body></html>`;

module.exports = { HTML: HTML };
