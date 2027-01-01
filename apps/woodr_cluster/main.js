'use strict';
/**
 * Cluster - a starter custom instrument cluster. Copy this app to design your own (see theme.js and
 * tools/design-center/README.md).
 *
 * OFF BY DEFAULT: it draws nothing until its one setting, "Show my cluster", is on. Then it puts a few shader layers
 * on the cluster's panel (theme.js) and the renderer turns the needles itself: one small message per new value,
 * no pixels uploaded; only a moving background gets one small number about 30 times a second. Switching the setting off takes every layer down.
 *
 * Read-only: it reads the engine speed, the car's speed and the gear, and sends nothing to the car. It tells the other
 * Woody apps which theme is on (match.js); Ambient Studio is the one that sets the cabin light.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const Car = require('./kit/car');
const { Theme } = require('./theme');
const { SpaceTheme } = require('./theme_space');
const { LOOKS } = require('./looks');
const { Canvas, withAlpha } = require('./kit/canvas');
const { Trace } = require('./trace');
const { Demo } = require('./demo');
const { Alerts } = require('./alerts');
const { Match } = require('./match');
const shared = require('./shared');

let ClusterRender = null;
try { ClusterRender = require('./kit/cluster_render_client').ClusterRender; } catch (e) { /* reported when the setting is turned on */ }

const W = 1600, H = 520, SETTLE_MS = 500;
const hex = (c) => '#' + c.slice(0, 3).map((v) => ('0' + Math.round(v * 255).toString(16)).slice(-2)).join('');
/* [setting, name, colour]: the order on the screen */
const THEMES = [['space', 'Space', '#59ccff']].concat(Object.keys(LOOKS).map((k) => [k, LOOKS[k].title, hex(k === 'sound' ? LOOKS[k].speed : LOOKS[k].rev)]), [['starter', 'Starter dials', '#c8c8c8']]);

/** what the app does with or without its screen (autostart): reads the car, draws the cluster while the setting is on */
async function background(bg) {
    const car = new Car({ log: bg.log, spec: bg.spec, settings: bg.settings, signals: bg.signals }, ['rpm', 'speed', 'gear'], {});
    const o = { ClusterRender, Canvas, log: bg.log, name: 'woodr_cluster', unit: () => bg.settings.get('speedUnit'), open: () => bg.settings.get('open') !== false };
    const themes = { space: new SpaceTheme(o), starter: new Theme(o) };
    Object.keys(LOOKS).forEach((k) => { themes[k] = new SpaceTheme(o, LOOKS[k]); });
    const bgm = { car, theme: themes.space };
    /* BMW's own messages stay readable through every theme */
    const alerts = bgm.alerts = new Alerts({ log: bg.log, cr: () => bgm.theme.cr || null });
    /* one theme at a time: the other's layers come down first */
    const match = new Match(shared);
    const tell = () => match.tick(Date.now(), bgm.theme.on === true, Object.keys(themes).find((k) => themes[k] === bgm.theme), bg.settings.get('match') || 'all');
    const matchTimer = setInterval(tell, 1000);
    if (matchTimer.unref) matchTimer.unref();
    const apply = () => {
        const want = themes[bg.settings.get('theme')] || themes.space;
        if (want !== bgm.theme) { bgm.theme.show(false); bgm.theme = want; }
        bgm.theme.show(bg.settings.get('show') === true);
        alerts.tick(Date.now());
        tell();
    };
    let pick = null;                                      /* scrolling past themes loads only the one it stops on */
    const trace = new Trace(bg.dataDir, bg.log);
    let filming = false;
    const demo = new Demo({ on: () => bg.settings.get('demo') === true && bgm.theme.on, off: () => { bg.settings.set('demo', false); bg.log.info('cluster: demo off'); }, draw: (d) => bgm.theme.sample(d) });
    const demoTimer = setInterval(() => { filming = demo.tick(Date.now()); }, 100);
    if (demoTimer.unref) demoTimer.unref();
    bg.settings.set('demo', false);                       /* never on by itself after a start */
    car.onSample((d) => { demo.real(d, Date.now()); if (!filming || !demo.parked) bgm.theme.sample(d); trace.sample(d); }, () => {});
    bg.settings.onChange((k) => { if (k === 'theme') { clearTimeout(pick); pick = setTimeout(apply, SETTLE_MS); } else if (k === 'show') apply(); else if ((k === 'speedUnit' || k === 'open') && bgm.theme.on) { bgm.theme.show(false); apply(); } else if (k === 'match') tell(); });
    apply();
    alerts.start(bg.signals);
    process.on('exit', () => { bgm.theme.show(false); tell(); });
    return bgm;
}

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings } = ctx;
        const bgm = ctx.background || await background(ctx);
        function tile(cv, t, x, y, w, h, label, on, key, color, fn) {
            cv.roundRect(x, y, w, h, 12, on ? withAlpha('#e1001a', 0.6) : withAlpha(t.text, 0.12));
            if (color) cv.roundRect(x + 14, y + h - 18, w - 28, 6, 3, color);
            cv.text(label, x + w / 2, y + h / 2 + 8, 24, t.text, { font: 'bold', align: 'center' });
            if (cv.own) cv.target(x, y, w, h, fn, key, 12);
        }
        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            G.panel(cv, t, 24, 44, 1552, 468, 'Cluster');
            const on = settings.get('show') === true, now = settings.get('theme');
            /* every theme is one press away: the first press on one also puts the cluster on */
            THEMES.forEach((th, i) => tile(cv, t, 48 + (i % 4) * 380, 96 + Math.floor(i / 4) * 122, 364, 108, th[1], on && now === th[0], 'theme-' + th[0], th[2], () => {
                settings.set('theme', th[0]); if (!on) settings.set('show', true); ctx.log.info('theme: ' + th[0]); return render(); }));
            tile(cv, t, 48, 344, 490, 60, 'My cluster: ' + (on ? 'ON' : 'off'), on, 'show', null, () => { settings.set('show', !on); return render(); });
            const open = settings.get('open') !== false;
            tile(cv, t, 555, 344, 490, 60, 'Waze in the middle: ' + (open ? 'ON' : 'off'), open, 'open', null, () => { settings.set('open', !open); return render(); });
            const m = settings.get('match') || 'all', order = ['all', 'hud', 'off'];
            tile(cv, t, 1062, 344, 490, 60, 'Match: ' + { all: 'HUD and lights', hud: 'HUD only', off: 'off' }[m], m !== 'off', 'match', null, () => { settings.set('match', order[(order.indexOf(m) + 1) % 3]); return render(); });
            cv.text(on ? bgm.alerts.says() : 'Your cluster is off: the car shows its own.', 48, 444, 20, t.dim);
            cv.text('Also in the HUD menu on the steering wheel: Cluster theme.', 48, 478, 20, t.dim);
            G.frame(cv, t, ['Cluster'], 0, []);
            await ui.image('MAIN_GFX', cv);
        }
        settings.onChange(() => render().catch(() => {}));
        ctx.loop('MAIN', 1, render);
        render().catch((e) => ctx.log.warn('first render: ' + e));
    },
});
