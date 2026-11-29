'use strict';
/* ws.js - the server side of a WebSocket (RFC 6455), as small as the Design Center needs: text in, text and binary
 * out, ping, close. Written after kit/tools/emu.js's own, which it cannot export. */
const crypto = require('crypto');
const EventEmitter = require('events');

const GONE = 64 << 20;          /* bytes waiting to a page: past this it is closed (it gets the whole picture again) */

class Ws extends EventEmitter {
    constructor(sock, head) {
        super();
        this.sock = sock; this.buf = Buffer.alloc(0); this.open = true;
        sock.setNoDelay(true);
        sock.on('data', (d) => this._data(d));
        sock.on('close', () => { if (this.open) { this.open = false; this.emit('close'); } });
        sock.on('error', () => {});
        if (head && head.length) this._data(head);
    }
    _data(d) {
        this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
        for (;;) {
            const b = this.buf;
            if (b.length < 2) return;
            const op = b[0] & 15, masked = b[1] & 0x80;
            let len = b[1] & 127, o = 2;
            if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); o = 4; } else if (len === 127) { if (b.length < 10) return; len = b.readUInt32BE(6); o = 10; }
            if (!masked || len > 1 << 20) { this.close(1002); return; }
            if (b.length < o + 4 + len) return;
            const mask = b.slice(o, o + 4), p = Buffer.from(b.slice(o + 4, o + 4 + len));
            for (let i = 0; i < p.length; i++) p[i] ^= mask[i & 3];
            this.buf = b.slice(o + 4 + len);
            if (op === 8) { this.close(); return; }
            if (op === 9) { this._frame(10, p); continue; }
            if (op !== 1) continue;
            let m = null;
            try { m = JSON.parse(p.toString('utf8')); } catch (e) { continue; }
            if (m && typeof m === 'object') this.emit('message', m);
        }
    }
    _frame(op, p) {
        if (!this.open) return;
        if (this.sock.writableLength > GONE) { this.sock.destroy(); return; }
        const n = p.length, h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
        h[0] = 0x80 | op;
        if (n < 126) h[1] = n; else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2); } else { h[1] = 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(n, 6); }
        this.sock.write(Buffer.concat([h, p]));
    }
    send(x) { if (Buffer.isBuffer(x)) this._frame(2, x); else this._frame(1, Buffer.from(JSON.stringify(x))); }
    close(code) {
        if (!this.open) return;
        const p = Buffer.alloc(2); p.writeUInt16BE(code || 1000, 0);
        this._frame(8, p); this.open = false; this.sock.end(); this.emit('close');
    }
}

/** the handshake for an http 'upgrade'; returns a Ws, or null (and closes) when it is not a WebSocket request */
function accept(req, sock, head) {
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') { sock.destroy(); return null; }
    const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
    return new Ws(sock, head);
}

module.exports = { Ws, accept };
