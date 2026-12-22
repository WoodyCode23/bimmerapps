/* car.js - the car around the layers: the G80 M3's own cluster, drawn by us and alive, and the rules it keeps.
 *
 * Positions are panel pixels (1920 x 720), read off photos of test grids drawn on the owner's car in November 2026 and
 * squared up from the grid (error 1 to 2 px on the grid, up to 6 px on the stock dials). Colours are by eye. This is
 * our own drawing: no BMW picture is in it. One layout only (the Comfort dials with the map); the others are not here.
 *
 * What the car does, as measured:
 *   - small layers are drawn over the stock dials, which stay up;
 *   - a layer the size of the whole panel makes the car take its own scene away (dials, map, messages). What shows
 *     through a see-through part of such a layer is black, not the dials. The bottom strip stays;
 *   - the car keeps PARK, the gear letter and the driver's belt lamp on top of everything;
 *   - a layer over the gear letter's window makes the car paint black boxes over the picture. They stay after the
 *     layer is gone, until the cluster redraws (opening a door did it);
 *   - the display is not a rectangle: the hood hides the top corners, the driver camera the top middle.
 * Shared by the page and its tests (Node): everything but the draw functions is plain data in, data out. */
(function (root) {
    'use strict';
    var W = 1920, H = 720, STRIP_Y = 646;

    /* the gear letter's window in the strip (ours reads P at x 1441-1488; the window is the other developers' figure) */
    var GEAR_WIN = { x: 1380, y: 656, w: 80, h: 64 };
    /* where the boxes came up on this car, and the figure from others' cars (x 1406-1597) */
    var BOXES = [{ x: 798, y: 288, w: 242, h: 99 }, { x: 1220, y: 324, w: 171, h: 72 }, { x: 1395, y: 665, w: 45, h: 32 }, { x: 1881, y: 675, w: 27, h: 25 }];
    var GLASS = [[0, 205], [60, 155], [127, 115], [200, 80], [318, 37], [480, 18], [650, 6], [750, 0], [1190, 0], [1270, 6], [1440, 18], [1605, 33],
        [1720, 80], [1800, 117], [1860, 155], [1920, 208], [1920, 690], [1905, 712], [1885, 720], [35, 720], [15, 712], [0, 690]];
    var CAMERA = [[762, 0], [757, 20], [796, 125], [818, 135], [1132, 135], [1152, 125], [1191, 20], [1186, 0]];

    /* the dials: value -> a point on the outer line, and its number's middle */
    var MPH = [[0, 375, 640, 443, 583], [20, 267, 632, 341, 583], [40, 185, 547, 273, 516], [60, 125, 447, 216, 427], [80, 82, 342, 180, 341], [100, 133, 238, 237, 251],
        [120, 225, 158, 312, 185], [140, 330, 90, 399, 136], [160, 450, 66, 501, 110], [180, 573, 50, 600, 97], [200, 700, 36, 699, 92]];
    var RPM = [[0, 1549, 640, 1487, 585], [1000, 1688, 605, 1610, 560], [2000, 1779, 480, 1684, 455], [3000, 1840, 337, 1730, 338], [4000, 1768, 215, 1679, 240],
        [5000, 1650, 122, 1588, 165], [6000, 1513, 70, 1471, 118], [7000, 1365, 50, 1349, 98], [8000, 1215, 36, 1216, 92]];

    function hits(r, b) { return r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y; }
    /** a layer's rectangle as drawn (its scale about its pivot; a turned layer counts as its unturned rectangle) */
    function rectOf(l) {
        var sx = l.sx === undefined ? 1 : l.sx, sy = l.sy === undefined ? 1 : l.sy;
        var px = l.px === undefined || l.px === null ? l.w / 2 : l.px, py = l.py === undefined || l.py === null ? l.h / 2 : l.py;
        return { x: l.x + px * (1 - sx), y: l.y + py * (1 - sy), w: l.w * sx, h: l.h * sy };
    }
    /** what the shown panel layers make the car do: { stock: its dials are up, gear: its gear letter is covered } */
    function judge(layers) {
        var r = { stock: true, gear: false };
        layers.forEach(function (l) {
            if (l.target !== 'panel' || !l.visible || l.state !== 'shown' || l.opacity === 0) return;
            var q = rectOf(l);
            if (q.w >= W - 20 && q.h >= STRIP_Y - 6) r.stock = false;
            if (hits(q, GEAR_WIN)) r.gear = true;
        });
        return r;
    }

    /** where a value is on a dial: the outer point and the number's point, between two marks */
    function at(dial, v) {
        var a = dial[0], b = dial[dial.length - 1], i;
        v = Math.max(a[0], Math.min(b[0], v));
        for (i = 1; i < dial.length; i++) if (v <= dial[i][0]) { a = dial[i - 1]; b = dial[i]; break; }
        var k = (v - a[0]) / (b[0] - a[0]), p = dial[Math.max(0, i - 2)], q = dial[Math.min(dial.length - 1, i + 1)];
        function cr(j) { var k2 = k * k, k3 = k2 * k; return 0.5 * (2 * a[j] + (b[j] - p[j]) * k + (2 * p[j] - 5 * a[j] + 4 * b[j] - q[j]) * k2 + (3 * a[j] - p[j] - 3 * b[j] + q[j]) * k3); }
        return { x: cr(1), y: cr(2), nx: cr(3), ny: cr(4) };
    }

    /* ---------------- drawing (a 2D canvas) ---------------- */
    var WHITE = '#f4f3ee', RED = '#e8202e', FONT = 'Bahnschrift, "Segoe UI", system-ui, sans-serif';
    function poly(g, pts) { g.beginPath(); pts.forEach(function (p, i) { if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.closePath(); }
    function text(g, s, x, y, size, o) {
        o = o || {};
        g.save(); g.translate(x, y); g.scale(o.wide || 1, 1);
        g.font = (o.weight || 600) + ' ' + size + 'px ' + FONT; g.fillStyle = o.color || WHITE; g.textAlign = o.align || 'center'; g.textBaseline = 'middle';
        g.fillText(s, 0, 0); g.restore();
    }
    function curve(g, dial, from, to) { for (var i = 0, n = 90; i <= n; i++) { var p = at(dial, from + (to - from) * i / n); g.lineTo(p.x, p.y); } }

    function drawDial(g, dial, value, o) {
        var last = dial[dial.length - 1][0];
        g.save();
        g.lineJoin = 'round'; g.lineCap = 'butt';
        /* the grey field inside the numbers */
        poly(g, o.field); g.fillStyle = '#26272d'; g.fill(); g.strokeStyle = '#55565c'; g.lineWidth = 2; g.stroke();
        /* the outer line: a wide soft one under a sharp one */
        g.beginPath(); g.moveTo(o.foot[0], o.foot[1]); curve(g, dial, 0, last);
        g.strokeStyle = 'rgba(200,205,215,0.16)'; g.lineWidth = 34; g.stroke();
        g.strokeStyle = '#8c8d92'; g.lineWidth = 11; g.stroke();
        g.strokeStyle = WHITE; g.lineWidth = 5; g.stroke();
        if (o.band) o.band(g);
        for (var v = 0; v <= last; v += o.minor) {
            var p = at(dial, v), dx = p.nx - p.x, dy = p.ny - p.y, d = Math.sqrt(dx * dx + dy * dy) || 1, major = v % o.major === 0;
            g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x + dx / d * (major ? 14 : 8), p.y + dy / d * (major ? 14 : 8));
            g.strokeStyle = WHITE; g.lineWidth = major ? 5 : 3; g.stroke();
            if (major) { g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x + dx * 0.62, p.y + dy * 0.62); g.strokeStyle = 'rgba(220,222,228,0.55)'; g.lineWidth = 3; g.stroke(); }
        }
        /* the pointer: a red bar from the line to the numbers, with its glow running into the field */
        var q = at(dial, value), glow = g.createRadialGradient(q.nx, q.ny, 4, q.nx, q.ny, 105);
        glow.addColorStop(0, 'rgba(240,20,40,0.75)'); glow.addColorStop(1, 'rgba(240,20,40,0)');
        g.save(); poly(g, o.field); g.clip(); g.fillStyle = glow; g.fillRect(q.nx - 110, q.ny - 110, 220, 220); g.restore();
        g.beginPath(); g.moveTo(q.x, q.y); g.lineTo(q.nx, q.ny); g.strokeStyle = RED; g.lineWidth = 11; g.stroke();
        g.strokeStyle = '#ff7a80'; g.lineWidth = 3; g.stroke();
        dial.forEach(function (m) { text(g, o.label(m[0]), m[3], m[4], o.size, { weight: 700, wide: 1.25 }); });
        g.restore();
    }

    function drawMap(g, s) {
        g.save();
        poly(g, [[700, 130], [1215, 130], [1300, 210], [1395, 330], [1395, 400], [1300, 600], [610, 600], [530, 400], [530, 320], [630, 190]]);
        var c = g.createRadialGradient(960, 360, 60, 960, 360, 430);
        c.addColorStop(0, '#46577c'); c.addColorStop(0.7, '#26324c'); c.addColorStop(1, 'rgba(12,14,22,0)');
        g.fillStyle = c; g.fill(); g.clip();
        /* made-up roads that slide with the distance driven */
        var y = ((s.dist || 0) * 2) % 260;
        g.strokeStyle = '#7fa6cc'; g.lineWidth = 12;
        for (var i = -1; i < 3; i++) { g.beginPath(); g.moveTo(480, y + i * 260 + 60); g.lineTo(960, y + i * 260); g.lineTo(1440, y + i * 260 + 40); g.stroke(); }
        g.lineWidth = 16; g.beginPath(); g.moveTo(960, 0); g.lineTo(960, 720); g.stroke();
        g.restore();
        g.beginPath(); g.arc(960, 500, 30, 0, 7); g.fillStyle = 'rgba(130,180,225,0.45)'; g.fill();
        poly(g, [[960, 478], [976, 518], [960, 508], [944, 518]]); g.fillStyle = '#e6fbff'; g.fill();
    }

    /** the car's own scene: under the layers, gone while a whole-panel layer is up (the strip stays) */
    function drawStock(g, s, up) {
        g.fillStyle = '#07080d'; g.fillRect(0, 0, W, H);
        if (up) {
            drawMap(g, s);
            drawDial(g, MPH, s.speed / 1.609344, { foot: [697, 646], major: 20, minor: 10, size: 36, label: String,
                field: [[745, 100], [700, 104], [540, 118], [440, 140], [330, 185], [240, 265], [205, 310], [203, 365], [240, 450], [290, 520], [335, 583], [593, 583], [510, 370], [512, 320], [560, 235], [640, 138], [738, 117]] });
            drawDial(g, RPM, s.rpm, { foot: [1225, 646], major: 1000, minor: 500, size: 50, label: function (v) { return v ? String(v / 1000) : s.rpm > 300 ? '0' : 'OFF'; },
                field: [[1172, 100], [1250, 107], [1400, 118], [1520, 145], [1600, 188], [1680, 265], [1718, 320], [1718, 370], [1680, 450], [1620, 540], [1560, 583], [1327, 583], [1408, 400], [1412, 340], [1390, 290], [1290, 140], [1180, 115]],
                band: function (c) { c.lineWidth = 9; c.strokeStyle = '#ff4a26'; c.beginPath(); band(c, 7180, 7970); c.stroke(); c.strokeStyle = '#ffd21f'; c.beginPath(); band(c, 6680, 7120); c.stroke(); } });
            text(g, 'mph', 460, 622, 26, { color: '#b9bac0', weight: 400 }); text(g, '1/min x1000', 1417, 622, 26, { color: '#b9bac0', weight: 400 });
            text(g, String(Math.round(s.speed / 1.609344)), 612, 366, 84, { weight: 700, wide: 1.15, align: 'right' });
            text(g, 'mph', 640, 386, 28, { align: 'left', weight: 400 });
            g.fillStyle = WHITE; g.fillRect(340, 410, 355, 4); poly(g, [[280, 406], [330, 406], [346, 415], [292, 416]]); g.fill();
            /* the small gauges: fuel on the left, oil and coolant on the right (they do not move here) */
            g.lineWidth = 6; g.strokeStyle = WHITE;
            g.beginPath(); g.moveTo(28, 452); g.quadraticCurveTo(2, 490, 14, 520); g.lineTo(60, 600); g.quadraticCurveTo(92, 654, 163, 650); g.stroke();
            g.beginPath(); g.moveTo(1895, 446); g.quadraticCurveTo(1925, 492, 1905, 530); g.lineTo(1868, 590); g.quadraticCurveTo(1828, 656, 1762, 650); g.stroke();
            text(g, '1', 64, 470, 30, { weight: 700 }); text(g, '1/2', 100, 549, 30, { weight: 700 }); text(g, '0', 159, 605, 30, { weight: 700 });
            text(g, '300', 1841, 477, 30, { weight: 700, wide: 1.2 }); text(g, '210', 1824, 546, 30, { weight: 700, wide: 1.2 }); text(g, '120', 1770, 602, 30, { weight: 700, wide: 1.2 });
            if (s.message) {
                var m = g.createLinearGradient(0, 605, 0, 720); m.addColorStop(0, '#3a3b41'); m.addColorStop(1, '#121318');
                g.beginPath(); g.moveTo(700, 720); g.lineTo(700, 628); g.quadraticCurveTo(715, 606, 750, 606); g.lineTo(1175, 606); g.quadraticCurveTo(1205, 606, 1223, 628); g.lineTo(1223, 720); g.closePath();
                g.fillStyle = m; g.fill(); g.strokeStyle = WHITE; g.lineWidth = 5; g.beginPath(); g.moveTo(700, 628); g.quadraticCurveTo(715, 606, 750, 606); g.lineTo(1175, 606); g.quadraticCurveTo(1205, 606, 1223, 628); g.stroke();
                text(g, s.message, 968, 660, 30);
            }
        }
        /* the strip */
        text(g, '350 mi', 240, 686, 32); text(g, s.clock || '', 440, 686, 32); text(g, '+53 °F', 1655, 684, 32);
        if (s.belt) [518, 543, 568].forEach(function (x) { belt(g, x, 700, 0.62); });
    }
    function band(c, from, to) { for (var i = 0; i <= 12; i++) { var p = at(RPM, from + (to - from) * i / 12); if (i) c.lineTo(p.x, p.y + 9); else c.moveTo(p.x, p.y + 9); } }
    function belt(g, x, y, k) {
        g.save(); g.translate(x, y); g.scale(k, k); g.fillStyle = '#ff3a34';
        g.beginPath(); g.arc(0, -20, 8, 0, 7); g.fill(); g.beginPath(); g.moveTo(-14, 16); g.quadraticCurveTo(-14, -10, 0, -10); g.quadraticCurveTo(14, -10, 14, 16); g.closePath(); g.fill();
        g.strokeStyle = '#1a0406'; g.lineWidth = 4; g.beginPath(); g.moveTo(12, -8); g.lineTo(-10, 14); g.stroke(); g.restore();
    }

    /** what the car paints over every layer: its lamps, the gear letter, and the black boxes once they are up */
    function drawOver(g, s, boxes) {
        if (boxes) { g.fillStyle = '#05060a'; BOXES.forEach(function (b) { g.fillRect(b.x, b.y, b.w, b.h); }); }
        var gear = String(s.gear || 'P');
        text(g, gear, 1465, 681, 42, { weight: 700, wide: gear.length > 1 ? 1.05 : 1.35 });
        if (gear === 'P') text(g, 'PARK', 1879, 233, 32, { color: '#ff2b3f', weight: 400 });
        if (s.belt) belt(g, 610, 690, 1);
    }

    /** what the driver cannot see: the hood over the corners, the camera in the top middle */
    function drawMask(g) {
        g.save();
        g.beginPath(); g.rect(0, 0, W, H); GLASS.forEach(function (p, i) { if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); g.closePath();
        g.fillStyle = '#000'; g.fill('evenodd');
        poly(g, CAMERA); g.fillStyle = '#08080a'; g.fill(); g.strokeStyle = '#2c2c30'; g.lineWidth = 4; g.stroke();
        g.restore();
    }

    var api = { GEAR_WIN: GEAR_WIN, BOXES: BOXES, GLASS: GLASS, CAMERA: CAMERA, MPH: MPH, RPM: RPM, judge: judge, rectOf: rectOf, at: at, drawStock: drawStock, drawOver: drawOver, drawMask: drawMask };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DcCar = api;
})(this);
