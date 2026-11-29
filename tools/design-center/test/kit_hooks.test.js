'use strict';
/* node tools/design-center/test/kit_hooks.test.js
 * The kit's emulator runs on this computer (Windows included) and takes any signal from the page as {t:'feed'}. */
const { python, start, stop, page, check, done } = require('./helpers');

const PORT = 8197;
const WHEEL = 'de.bmw.infotainment.controlelements.SteeringWheelPushButton';

(async () => {
    const emu = start(['kit/tools/emu.js', 'woodr_hud', '--port', String(PORT)], { EMU_PREVIEW_ONLY: '1', EMU_PYTHON: python() });
    let ws = null;
    try {
        await check('the emulator starts the HUD app on this computer', async () => {
            ws = await page('ws://127.0.0.1:' + PORT + '/ws', 30000).catch((e) => { throw new Error(e.message + '\n' + emu.out.slice(-600)); });
            await ws.wait((m) => m.t === 'status' && m.s === 'running', 120000).catch((e) => { throw new Error(e.message + '\n' + emu.out.slice(-600)); });
        });
        await check('a feed from the page reaches the app as the car\'s signal (the wheel\'s menu button opens the HUD menu)', async () => {
            if (!ws) throw new Error('no page');
            ws.json({ t: 'feed', iface: WHEEL, field: 'statusSpecialFunctionButton', value: { operationPushButtonSpecialFunction: 'TASTER_GEDRUECKT' } });
            await ws.wait((m) => m.t === 'log' && (m.lines || []).some((l) => /menu: open/.test(l[1])), 5000);
        });
    } finally {
        if (ws) ws.close();
        stop(emu);
    }
    done();
})();
