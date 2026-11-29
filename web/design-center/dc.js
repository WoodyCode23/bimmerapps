/* dc.js - the Design Center page: the cluster and HUD panes drawn from the stand-in's layers, and the panel.
 * The centre screen is the kit's emulator in a frame. Messages: tools/design-center/server.js. */
(function () {
    'use strict';
    var S = window.DcStack;
    var $ = function (id) { return document.getElementById(id); };
    var layers = {};                    /* id -> { l: layer fields, c: canvas iw x ih with its pixels } */
    var ws = null, hello = null, dirty = true;
    var bgCluster = new Image(), bgRoad = new Image();
    bgCluster.src = 'placeholder-cluster.png'; bgRoad.src = 'placeholder-road.png';
    bgCluster.onload = bgRoad.onload = function () { dirty = true; };

    /* ---------------- the connection ---------------- */
    function connect() {
        ws = new WebSocket('ws://' + location.host + '/dc');
        ws.binaryType = 'arraybuffer';
        ws.onmessage = function (e) { if (typeof e.data === 'string') onJson(JSON.parse(e.data)); else onPixels(e.data); };
        ws.onclose = function () { layers = {}; dirty = true; setTimeout(connect, 1000); };
    }
    function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

    function onJson(m) {
        if (m.t === 'hello') {
            hello = m;
            if ($('centre').src !== m.centre) $('centre').src = m.centre;
        } else if (m.t === 'apps') {
            $('apps').textContent = '';
            var err = '';
            m.apps.forEach(function (a) {
                var s = document.createElement('span');
                var b = document.createElement('b'); b.textContent = a.id; s.appendChild(b);
                var st = document.createElement('span'); st.textContent = ' ' + a.status; st.className = a.status === 'running' ? 'running' : /exited|error/.test(a.status) ? 'bad' : '';
                s.appendChild(st);
                $('apps').appendChild(s);
                if (/exited|error/.test(a.status) && a.text) err += a.id + ': ' + a.text.slice(-600) + '\n';
            });
            $('err').textContent = err;
        } else if (m.t === 'layer') {
            var l = m.layer, have = layers[l.id];
            if (!have || have.l.iw !== l.iw || have.l.ih !== l.ih) {
                var c = document.createElement('canvas'); c.width = l.iw; c.height = l.ih;
                layers[l.id] = { l: l, c: c };
            } else have.l = l;
            dirty = true;
        } else if (m.t === 'drop') { delete layers[m.id]; dirty = true; }
        else if (m.t === 'gate') { $('gmenu').className = 'dot' + (m.menu ? ' on' : ''); $('groll').className = 'dot' + (m.roll ? ' on' : ''); }
    }

    /* binary: u32 id length | id | u16 n | n x {u16 x, y, w, h} | RGBA (n 0: the whole image) */
    function onPixels(buf) {
        var v = new DataView(buf), n = v.getUint32(0, true);
        var id = new TextDecoder().decode(new Uint8Array(buf, 4, n));
        var o = 4 + n, rn = v.getUint16(o, true); o += 2;
        var it = layers[id];
        if (!it) return;
        var g = it.c.getContext('2d'), rects = [];
        for (var i = 0; i < rn; i++, o += 8) rects.push({ x: v.getUint16(o, true), y: v.getUint16(o + 2, true), w: v.getUint16(o + 4, true), h: v.getUint16(o + 6, true) });
        if (!rn) rects.push({ x: 0, y: 0, w: it.l.iw, h: it.l.ih });
        rects.forEach(function (r) {
            var bytes = r.w * r.h * 4;
            if (o + bytes > buf.byteLength) return;
            g.putImageData(new ImageData(new Uint8ClampedArray(buf.slice(o, o + bytes)), r.w, r.h), r.x, r.y);
            o += bytes;
        });
        dirty = true;
    }

    /* ---------------- drawing ---------------- */
    function drawLayer(g, it) {
        var l = it.l, px = l.px === undefined ? l.w / 2 : l.px, py = l.py === undefined ? l.h / 2 : l.py;
        g.save();
        g.globalAlpha = l.opacity === undefined ? 1 : l.opacity;
        g.imageSmoothingEnabled = l.sampling === 'bilinear';
        g.translate(l.x + px, l.y + py);
        if (l.rotate) g.rotate(l.rotate * Math.PI / 180);
        g.scale(l.sx || 1, l.sy || 1);
        g.drawImage(it.c, 0, 0, l.iw, l.ih, -px, -py, l.w, l.h);
        g.restore();
    }
    function listOf(target) { return S.order(Object.keys(layers).map(function (k) { return layers[k].l; }), target).map(function (l) { return layers[l.id]; }); }

    var hudBuf = document.createElement('canvas'); hudBuf.width = 800; hudBuf.height = 480;
    function draw() {
        requestAnimationFrame(draw);
        if (!dirty) return;
        dirty = false;
        /* the cluster: the stock picture behind, our layers over it, nothing below y 646 */
        var g = $('cluster').getContext('2d');
        g.clearRect(0, 0, 1920, 720);
        if (bgCluster.complete && bgCluster.naturalWidth) g.drawImage(bgCluster, 0, 0);
        g.save(); g.beginPath(); g.rect(0, 0, 1920, S.PANEL_BOTTOM); g.clip();
        listOf('panel').forEach(function (it) { drawLayer(g, it); });
        g.restore();
        /* the HUD: drawn on black, then added to the road as light (black is clear); full strength only in the window */
        var b = hudBuf.getContext('2d');
        b.fillStyle = '#000'; b.fillRect(0, 0, 800, 480);
        listOf('hud').forEach(function (it) { drawLayer(b, it); });
        var h = $('hud').getContext('2d'), w = S.HUD_WINDOW;
        h.globalCompositeOperation = 'source-over'; h.globalAlpha = 1;
        h.clearRect(0, 0, 800, 480);
        if (bgRoad.complete && bgRoad.naturalWidth) h.drawImage(bgRoad, 0, 0);
        h.globalCompositeOperation = 'lighter';
        h.globalAlpha = 0.15; h.drawImage(hudBuf, 0, 0);
        h.save(); h.beginPath(); h.rect(w.x, w.y, w.w, w.h); h.clip(); h.globalAlpha = 0.85; h.drawImage(hudBuf, 0, 0); h.restore();
        h.globalCompositeOperation = 'source-over'; h.globalAlpha = 1;
        h.setLineDash([6, 6]); h.strokeStyle = 'rgba(255,255,255,0.25)'; h.strokeRect(w.x + 0.5, w.y + 0.5, w.w - 1, w.h - 1); h.setLineDash([]);
    }

    /* ---------------- the panel ---------------- */
    var SIG = [['rpm', 'Revs', 0, 8000, 50, 900], ['speed', 'km/h', 0, 300, 1, 0], ['coolant', 'Coolant', -20, 130, 1, 90], ['oil', 'Oil', -20, 150, 1, 95],
        ['torque', 'Torque', 0, 800, 5, 40], ['gLong', 'g long', -1.5, 1.5, 0.05, 0], ['gLat', 'g lat', -1.5, 1.5, 0.05, 0]];
    var sig = { mode: 'demo', v: { gear: 'P' } };
    SIG.forEach(function (s) {
        sig.v[s[0]] = s[5];
        var lab = document.createElement('label'), name = document.createElement('span'), r = document.createElement('input'), out = document.createElement('output');
        name.textContent = s[1]; r.type = 'range'; r.min = s[2]; r.max = s[3]; r.step = s[4]; r.value = s[5]; out.textContent = s[5];
        r.oninput = function () { sig.v[s[0]] = Number(r.value); out.textContent = r.value; manual(); };
        lab.appendChild(name); lab.appendChild(r); lab.appendChild(out); $('sig').appendChild(lab);
    });
    var gl = document.createElement('label'), gn = document.createElement('span'), gs = document.createElement('select');
    gn.textContent = 'Gear';
    ['P', 'R', 'N', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'].forEach(function (x) { var o = document.createElement('option'); o.textContent = x; gs.appendChild(o); });
    gs.onchange = function () { sig.v.gear = gs.value; manual(); };
    gl.appendChild(gn); gl.appendChild(gs); gl.appendChild(document.createElement('span')); $('sig').appendChild(gl);
    function manual() { sig.mode = 'manual'; $('manual').className = 'on'; $('demo').className = ''; send({ t: 'sig', mode: 'manual', v: sig.v }); }
    $('manual').onclick = manual;
    $('demo').onclick = function () { sig.mode = 'demo'; $('demo').className = 'on'; $('manual').className = ''; send({ t: 'sig', mode: 'demo', v: sig.v }); };

    Array.prototype.forEach.call(document.querySelectorAll('[data-w]'), function (b) { b.onclick = function () { send({ t: 'wheel', b: b.getAttribute('data-w') }); }; });
    var KEYS = { m: 'menu', M: 'menu', ArrowUp: 'up', ArrowDown: 'down', Enter: 'press' };
    document.addEventListener('keydown', function (e) {
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || !KEYS[e.key]) return;
        e.preventDefault(); send({ t: 'wheel', b: KEYS[e.key] });
    });
    var stockOn = false;
    $('stock').onclick = function () { stockOn = !stockOn; this.textContent = 'Stock pop-up on the HUD: ' + (stockOn ? 'on' : 'off'); this.className = stockOn ? 'on' : ''; send({ t: 'stock', target: 'hud', on: stockOn }); };

    connect();
    requestAnimationFrame(draw);
    window.DcPage = { layers: function () { return layers; }, send: send };
})();
