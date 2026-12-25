// A browser on app.dibs.cc/account for the tests: the real page scripts (web/transport.js,
// web/account.js) on a small DOM made from account.html, the relay's real account code
// (relay/src/accounts.js) behind fetch, and a WebSocket that reaches a pretend Mac (mac-worker.mjs)
// the way the relay would. No network, no browser and nothing outside temp folders.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { registerHooks } from 'node:module';
import { Worker } from 'node:worker_threads';
import { tmp, sync, until } from './helpers.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const ORIGIN = 'https://app.dibs.cc';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15';

// accounts.js is a Worker module; its one Cloudflare import is the Durable Object base class.
registerHooks({
  resolve: (spec, ctx, next) => (spec === 'cloudflare:workers' ? { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true } : next(spec, ctx)),
});
const { Accounts, accountRoute } = await import('../relay/src/accounts.js');

// The relay: accounts in memory, the mail it would send, and the Macs connected to it.
export function relay() {
  const m = new Map(), mail = [], macs = new Map();
  const storage = { get: async k => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async k => { for (const x of [k].flat()) m.delete(x); },
    list: async ({ prefix = '', limit = Infinity } = {}) => new Map([...m].filter(([k]) => k.startsWith(prefix)).slice(0, limit)), getAlarm: async () => 1, setAlarm: async () => {} };
  const env = { ACCOUNT_SECRET: 'test-secret', EMAIL: { send: async x => { mail.push(x); } } };
  const accounts = new Accounts({ storage }, env);
  env.ACCOUNTS = { idFromName: x => x, get: () => ({ fetch: (url, init) => accounts.fetch(new Request(url, init)) }) };
  return { mail, macs, refused: [],
    async fetch(where, init = {}) {
      const url = new URL(where, ORIGIN);
      const r = await accountRoute(new Request(url, { ...init, headers: { ...init.headers, ...(init.method !== 'GET' && { Origin: ORIGIN }) } }), env, url, { from: 'Safari on Mac' });
      if (!r.ok) this.refused.push([url.pathname, r.status, (await r.clone().json()).error]);
      return r;
    } };
}

// A Mac with dibs on it: its own ~/.dibs and identity, connected to that relay.
export async function mac(t, r, name) {
  const home = tmp(t, 'mac');
  const w = new Worker(path.join(import.meta.dirname, 'mac-worker.mjs'), { env: { ...process.env, DIBS_HOME: home }, workerData: { name } });
  t.after(() => w.terminate());
  const tabs = new Map();
  w.on('message', m => tabs.get(m.ch)?.(m));
  await new Promise(resolve => w.once('message', resolve));
  const cli = (...args) => sync(home, args, { agent: 'person', env: { DIBS_OWNER: '1' } });
  // The real command, and the link it prints.
  const link = (...flags) => {
    const out = cli('connect', '--account', ...flags).out;
    const url = out.match(/https:\/\/app\.dibs\.cc\/account(#join=\S+)/);
    r.macs.set(url[1].slice(6, 28), { w, tabs, home });
    return url[1];
  };
  return { home, cli, link, relayJson: () => JSON.parse(fs.readFileSync(path.join(home, 'relay.json'), 'utf8')) };
}

// A link's ticket as the Mac registers it with the relay (src/relay.mjs tokenHash).
const tokenHash = b => crypto.createHash('sha256').update('dibs-relay-token-v1\0').update(b).digest().subarray(0, 16).toString('base64url');

function socket(r) {
  return class {
    constructor(url) {
      this.readyState = 0;
      this.mac = r.macs.get(url.split('/').at(-1));
      this.ch = crypto.randomBytes(16).toString('base64url');
      setImmediate(() => { this.readyState = 1; this.onopen?.(); });
    }
    text(x) { setImmediate(() => this.onmessage?.({ data: JSON.stringify(x) })); }
    send(b) {
      if (typeof b !== 'string') return this.mac.w.postMessage({ t: 'data', ch: this.ch, b: new Uint8Array(b) });
      const m = JSON.parse(b);
      if (m.t === 'ping') return;
      const pairs = this.mac ? JSON.parse(fs.readFileSync(path.join(this.mac.home, 'relay.json'), 'utf8')).pairs : [];
      const open = pairs.some(p => p.exp > Date.now() && p.th === tokenHash(Buffer.from(m.ticket, 'base64url')));
      if (!open) { this.text({ t: 'refused', why: 'no-pairing' }); return setImmediate(() => this.close()); }
      this.mac.tabs.set(this.ch, x => (x.t === 'data' ? this.onmessage?.({ data: x.b.buffer.slice(x.b.byteOffset, x.b.byteOffset + x.b.byteLength) }) : x.t === 'kick' ? this.close() : null));
      this.mac.w.postMessage({ t: 'open', ch: this.ch });
      this.text({ t: 'mac', up: true });
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; setImmediate(() => this.onclose?.()); }
  };
}

function indexedDb() {
  const dbs = new Map();
  return { open(name) {
    const req = {};
    setImmediate(() => {
      const fresh = !dbs.has(name);
      if (fresh) dbs.set(name, new Map());
      const stores = dbs.get(name);
      req.result = {
        createObjectStore: (s, o) => stores.set(s, { m: new Map(), key: o?.keyPath }),
        transaction: s => {
          const t = {}, { m, key } = stores.get(s);
          setImmediate(() => t.oncomplete?.());
          return Object.assign(t, { objectStore: () => ({ get: k => ({ result: structuredClone(m.get(k)) }), getAll: () => ({ result: structuredClone([...m.values()]) }),
            put: (v, k) => { m.set(key ? v[key] : k, structuredClone(v)); return {}; }, delete: k => { m.delete(k); return {}; } }) });
        } };
      if (fresh) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  } };
}

class El {
  constructor(tag = 'div', id = '') { Object.assign(this, { tag, id, hidden: false, disabled: false, value: '', className: '', dataset: {}, kids: [], own: '', on: {} }); this.classList = { toggle() {}, add() {}, remove() {} }; }
  get textContent() { return this.own + this.kids.map(k => k.textContent).join(''); }
  set textContent(x) { this.own = String(x); this.kids = []; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.own = ''; this.kids = k; }
  addEventListener(e, f) { (this.on[e] ||= []).push(f); }
  setAttribute() {}
  querySelector(q) { return (this.found ||= {})[q] ||= new El(q); }
  focus() {}
  fire(e) { return Promise.all((this.on[e] || []).map(f => f({ preventDefault() {}, target: this }))); }
}

// One browser profile. passkeys: navigator.credentials, or null for a browser without any.
export function browser(r, { passkeys = null } = {}) {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'account.html'), 'utf8');
  const indexedDB = indexedDb();
  // A tab at /account<hash>. A second tab shares the profile's storage.
  function open(hash = '') {
    const els = new Map(), views = [];
    for (const [, tag, attrs] of html.matchAll(/<(\w+)((?:\s[^<>]*)?)>/g)) {
      const id = /\bid="([^"]+)"/.exec(attrs)?.[1], view = /data-view="([^"]+)"/.exec(attrs)?.[1];
      if (!id && !view) continue;
      const e = new El(tag, id);
      e.hidden = /\shidden\b/.test(attrs);
      if (view) { e.dataset.view = view; views.push(e); }
      if (id) els.set(id, e);
    }
    const on = {};
    const root = { crypto: globalThis.crypto, indexedDB, WebSocket: socket(r), confirm: () => true, navigator: { userAgent: UA, credentials: passkeys }, ...(passkeys && { PublicKeyCredential: class {} }),
      location: { hash, search: '', pathname: '/account', protocol: 'https:', host: 'app.dibs.cc', hostname: 'app.dibs.cc' },
      history: { replaceState: () => { root.location.hash = ''; } },
      addEventListener: (e, f) => { on[e] = f; },
      document: { getElementById: id => els.get(id) || null, querySelector: () => null, querySelectorAll: () => views, createElement: tag => new El(tag), body: new El('body') } };
    for (const f of ['transport.js', 'account.js']) vm.runInThisContext(`(function (globalThis, fetch) {${fs.readFileSync(path.join(ROOT, 'web', f), 'utf8')}\n})`, { filename: f })(root, r.fetch.bind(r));
    const $ = id => { const e = els.get(id); if (!e) throw new Error(`no #${id} on the page`); return e; };
    const page = {
      $, has: id => els.has(id),
      view: () => views.find(v => !v.hidden)?.dataset.view || null,
      status: () => $('status').textContent,
      at: v => until(() => page.view() === v, 10e3).catch(() => { throw new Error(`the page shows ${page.view()} ("${page.status()}"), not ${v}`); }),
      says: re => until(() => re.test(page.status()), 10e3).catch(() => { throw new Error(`the page says "${page.status()}" on ${page.view()}, not ${re}`); }),
      click: id => $(id).fire('click'),
      // A link pasted into this tab.
      go: h => { root.location.hash = h; return on.hashchange(); },
      macs: () => $('machines').kids.map(k => k.textContent),
      // Signs in by email with the code the relay mailed.
      async signIn(email) {
        await page.at('signed-out');
        $('email').value = email;
        await $('email-form').fire('submit');
        await page.at('code');
        $('code-input').value = r.mail.at(-1).text.match(/\b\d{3} ?\d{3}\b/)[0];
        await $('code-form').fire('submit');
      },
    };
    return page;
  }
  return { open };
}
