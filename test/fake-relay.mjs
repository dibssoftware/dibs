// Stands in for the relay Worker (relay/src/index.js) so the suite can link two computers without wrangler:
// the same messages, none of the limits. test/live/link/run.mjs runs the same steps on the real one.
import http from 'node:http';
import crypto from 'node:crypto';

const hash = s => crypto.createHash('sha256').update(Buffer.concat([Buffer.from('dibs-relay-token-v1\0'), Buffer.from(s, 'base64url')])).digest().subarray(0, 16).toString('base64url');

// One WebSocket, the server's end: whole frames in, whole frames out, which is all these clients send.
function socket(s, head, on) {
  let buf = head, open = true;
  const send = (data, op = typeof data === 'string' ? 1 : 2) => {
    if (!open) return;
    const b = Buffer.from(data), h = b.length < 126 ? Buffer.from([0x80 | op, b.length]) : b.length < 65536 ? Buffer.from([0x80 | op, 126, b.length >> 8, b.length & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const l = Buffer.alloc(8); l.writeBigUInt64BE(BigInt(b.length)); return l; })()]);
    s.write(Buffer.concat([h, b]));
  };
  const gone = () => { if (!open) return; open = false; s.destroy(); on.close(); };
  const ws = { send: x => send(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x)), close() { send(Buffer.from([3, 232]), 8); gone(); } };
  const read = () => {
    while (open && buf.length >= 2) {
      const op = buf[0] & 15;
      let n = buf[1] & 127, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), body = Buffer.from(buf.subarray(at + 4, at + 4 + n)).map((x, i) => x ^ mask[i % 4]);
      buf = buf.subarray(at + 4 + n);
      if (op === 8) { send(body, 8); return gone(); }
      if (op === 9) send(body, 10); else if (op === 1) on.text(JSON.parse(body.toString()), ws); else if (op === 2) on.binary(Buffer.from(body), ws);
    }
  };
  s.on('data', d => { buf = Buffer.concat([buf, d]); read(); });
  // An http server's sockets stay half open when the other end goes, so its going is 'end' here.
  s.on('end', gone);
  s.on('close', gone);
  s.on('error', gone);
  setImmediate(read);
  return ws;
}

export async function fakeRelay() {
  const macs = new Map(), drops = new Map(), sockets = new Set();
  const mac = mid => macs.get(mid);
  function macSocket(mid, s, head) {
    const m = { tabs: new Map(), h: [], p: [] };
    const ws = m.ws = socket(s, head, {
      text(j) {
        if (j.t === 'auth') { mac(mid)?.ws.close(); macs.set(mid, m); return ws.send({ t: 'ok' }); }
        if (j.t === 'ping') return ws.send({ t: 'pong' });
        if (j.t === 'tokens') { Object.assign(m, { h: j.h, p: j.p }); return; }
        if (j.t === 'drops') { for (const [r, d] of drops) if (d.mid === mid) drops.delete(r); for (const d of j.d) drops.set(d.r, { mid, box: d.b }); return ws.send({ t: 'drops-res', ok: j.d.map(d => d.r), taken: [] }); }
        if (j.t === 'kick') m.tabs.get(j.ch)?.close();
      },
      binary: b => m.tabs.get(b.subarray(0, 16).toString('base64url'))?.send(b.subarray(16)),
      close() { if (mac(mid) === m) macs.delete(mid); for (const t of [...m.tabs.values()]) { t.send({ t: 'mac', up: false }); t.close(); } },
    });
    ws.send({ t: 'challenge', n: crypto.randomBytes(32).toString('base64url') });
  }
  function tabSocket(mid, s, head) {
    const id = crypto.randomBytes(16), ch = id.toString('base64url');
    let m = null;
    const ws = socket(s, head, {
      text(j) {
        if (m || j.t === 'ping') return;
        m = mac(mid);
        const ok = j.t === 'hello' ? m?.h.includes(hash(j.rt)) : m?.p.includes(hash(j.ticket));
        if (!m) { ws.send({ t: 'mac', up: false }); return ws.close(); }
        if (!ok) { ws.send({ t: 'refused', why: j.t === 'hello' ? 'unpaired' : 'no-pairing' }); return ws.close(); }
        m.tabs.set(ch, ws);
        m.ws.send({ t: 'open', ch });
        ws.send({ t: 'mac', up: true });
      },
      binary: b => m?.ws.send(Buffer.concat([id, b])),
      close() { if (m?.tabs.delete(ch)) m.ws.send({ t: 'gone', ch }); },
    });
  }
  const server = http.createServer((q, r) => {
    let b = '';
    q.on('data', d => { b += d; });
    q.on('end', () => { const box = q.url === '/pair/code' && drops.get(JSON.parse(b).r)?.box; r.writeHead(box ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(box ? { box } : { error: 'no' })); });
  });
  server.on('upgrade', (q, s, head) => {
    const [, role, mid] = /^\/ws\/(m|b)\/([\w-]{22})$/.exec(q.url);
    sockets.add(s);
    s.setNoDelay(true);
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`);
    (role === 'm' ? macSocket : tabSocket)(mid, s, head);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `ws://127.0.0.1:${server.address().port}`, close() { for (const s of sockets) s.destroy(); server.close(); } };
}
