'use strict';
/* contreport.js - what the tool woodr-dashrec says it is doing. The shared folder is open to every app on the car, so
 * the file counts only when root wrote it, and every value in it is checked before it is used as a name or a time. */
const fs = require('fs');
const NAME = /^\d\d\.\d\d\.\d{4}_\d\d_\d\d_\d\d_Event$/, FRESH_MS = 6000;
const num = (v, lo, hi) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : null);

function clean(j, now) {
    if (!j || ['off', 'waiting', 'recording'].indexOf(j.state) < 0 || num(j.at, now - FRESH_MS, now + FRESH_MS) === null) return null;
    const r = { state: j.state, current: NAME.test(j.current) ? j.current : '', since: num(j.since, 1, now + 5000) || 0, seconds: num(j.seconds, 1, 600) || 60, fps: num(j.fps, 0, 240) || 0, lost: num(j.lost, 0, 1e12) || 0,
        note: typeof j.note === 'string' ? j.note.replace(/[^\x20-\x7e]/g, ' ').slice(0, 120) : '', last: null };
    const l = j.last;
    if (l && NAME.test(l.name) && num(l.at, 1, now + 5000) !== null && num(l.seconds, 0, 900) !== null) r.last = { name: l.name, at: l.at, seconds: l.seconds, missing: num(l.missing, 0, 1e9) || 0, failed: !!l.failed };
    if (r.state === 'recording' && (!r.current || !r.since)) r.state = 'waiting';
    return r;
}
function readReport(file, now) {
    let fd = -1;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.uid !== 0 || st.size > 8192) return null;
        return clean(JSON.parse(fs.readFileSync(fd, 'utf8')), now);
    } catch (e) { return null; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch (e) { /* closed */ } }
}
module.exports = { readReport: readReport, clean: clean };
