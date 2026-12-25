// The Mac's half of the relay for test/page-browser.mjs, in a thread of its own so that each
// pretend Mac has its own DIBS_HOME: src/relay.mjs reads it once, as it loads.
import { parentPort, workerData } from 'node:worker_threads';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';

os.hostname = () => workerData.name;
syncBuiltinESMExports();
const relay = await import('../src/relay.mjs');
const peer = relay.macPeer({ send: (ch, b) => parentPort.postMessage({ t: 'data', ch, b: new Uint8Array(b) }), kick: ch => parentPort.postMessage({ t: 'kick', ch }), call: async () => ({ status: 200, json: {} }) });
parentPort.on('message', m => (m.t === 'open' ? peer.open(m.ch) : peer.data(m.ch, Buffer.from(m.b))));
parentPort.postMessage({ t: 'ready' });
