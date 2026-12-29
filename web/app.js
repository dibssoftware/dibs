'use strict';
(async () => {
  const $ = id => document.getElementById(id);
  const POLL = 4000;
  // How old a view's own data may get before the next poll asks again: the live
  // lists every other board poll, the reports (read from the whole event log) less often.
  const FRESH_MS = 8000;
  const REPORT_MS = 30000;
  const FRESH = 15 * 6e4;                        // a post this recent means the agent is at it
  const FEED_STEP = 80;
  // The Mac app's sidebar, in its order (scratchpad ia.md): the same names on both.
  const VIEWS = ['home', 'now', 'questions', 'messages', 'progress', 'queues', 'schedule', 'machines', 'later', 'envs', 'stats', 'history', 'settings'];
  const TITLES = { home: 'Home', now: 'Jobs', questions: 'Questions', messages: 'Messages', progress: 'Progress', queues: 'Queues', schedule: 'Schedule', machines: 'Machines', later: 'Later', envs: 'Environments', stats: 'Stats', history: 'History', settings: 'Settings' };
  // Views drawn from the board on every poll, as Now is.
  const LIVE = ['now', 'progress', 'queues', 'schedule'];
  // A phone, or a screen with nothing to hover with, is tapped, not clicked. Read each time: a window can narrow.
  const press = () => (matchMedia('(hover: none), (max-width: 760px)').matches ? 'Tap' : 'Click');
  // How calls reach dibs: transport.js when it's loaded (a plain fetch at 127.0.0.1,
  // the encrypted relay anywhere else), or the same plain fetch here without it.
  const T = window.dibsTransport || localTransport();
  function localTransport() {
    // The session token lives in localStorage, which belongs to this port alone (a cookie
    // would go to every server on 127.0.0.1). Private windows may refuse storage: then it
    // lasts as long as the tab.
    const KEY = 'dibs-session';
    let memo = null;
    const token = {
      get: () => { try { return localStorage.getItem(KEY) || memo; } catch { return memo; } },
      set: v => { memo = v; try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch {} },
    };
    return {
      remote: false, token, onState() {},
      async fetchApi(method, path, body) {
        const r = await fetch(path, { method, headers: { Accept: 'application/json', Authorization: `Bearer ${token.get() || ''}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: r.status, json: await r.json().catch(() => null) };
      },
    };
  }
  const token = T.token;
  const signedIn = () => T.remote || !!token.get();
  // Through the relay the Mac refuses messages, answers, the hook and the hours, and a
  // look-only pairing refuses every change (src/web.mjs remoteAccess): those controls give
  // way to a line saying where to do it. A Mac from before the board said so: guessed.
  // The first screen (Home) reads a small summary of its own, /api/brief; the rest read the board.
  const said = () => (view === 'home' ? brief || data : data || brief);
  const nowAt = () => said()?.now ?? Date.now();
  const remote = () => T.remote || said()?.remote === true;
  const canAct = () => said()?.canAct !== false;
  // Messages and answers: the Mac's own page, or a phone paired with --allow-talk, which asks for
  // Face ID on every send (web/transport.js talkProof). Every other paired browser sees where to do it.
  const canTalk = () => !remote() || said()?.canTalk === true;
  const LOOK_ONLY = 'This browser can only look. To change things from it, pair it again with dibs pair --remote --allow-actions.';
  // A 401: this browser's sign-in (or, through the relay, its pairing) is gone.
  function unauthorized() { if (!T.remote) token.set(null); signin(true); }
  // dibs open puts a one-time code in the address, after the #: used at once and wiped from it.
  const fromOpen = /^#code=([A-Z0-9-]{4,30})$/i.exec(location.hash)?.[1];
  if (fromOpen) history.replaceState(null, '', location.pathname);
  let data = null, brief = null, shown = FEED_STEP, timer = 0, boardLoading = false;
  // Through the relay the board takes a second or so to come (the encrypted session to the Mac,
  // then the Mac's answer): until it does, the app shows and says what it's waiting on (note).
  // Nothing from the board is kept in the browser: it stays end to end.
  let note = null;
  let [view, chosen] = parseHash();
  let statsSpan = '7d', histSpan = '7d', heatKind = 'run', thread = null, busy = new Set();

  // ---- Reads: one cache for everything the page shows ------------------------
  // Each answer is kept by its path with when it came. A view draws at once from
  // what's kept and asks for fresh data behind it, so switching views never waits
  // on the network. The reports (stats, history) also go to localStorage, so a new
  // tab draws them at once too, but only their numbers and names: every other string
  // (commands, purposes, reasons, the written summary) is blanked, top commands are
  // left out, nothing older than a day is drawn, and signing out or unpairing clears them.
  const cache = new Map(), inflight = new Map();
  const STORED = /^\/api\/(stats|history)\b/;
  // The person's last look at this page, kept in this browser: each device catches up from its own.
  // Back after AWAY_MS or more, the Now view starts with what happened meanwhile.
  const LOOK = 'dibs:look';
  const AWAY_MS = 15 * 6e4;
  let away = null;
  const looked = () => { try { localStorage.setItem(LOOK, String(Date.now())); } catch {} };
  function back() {
    let last = null;
    try { last = Number(localStorage.getItem(LOOK)) || null; } catch {}
    if (last && Date.now() - last >= AWAY_MS && !away) away = last;
    looked();
  }
  const recapPath = () => `/api/recap?since=${away}`;
  back();
  const STORED_FOR = 24 * 36e5;
  const NAME_KEYS = new Set(['who', 'by', 'to', 'act', 'kind', 'type', 'verb', 'rule', 'prio', 'res', 'since', 'name', 'label', 'state', 'id']);
  const numbersAndNames = (x, k) => (Array.isArray(x) ? (x.every(y => typeof y === 'string') && !NAME_KEYS.has(k) ? [] : x.map(y => numbersAndNames(y, k)))
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).filter(([k2]) => k2 !== 'commands').map(([k2, y]) => [k2, numbersAndNames(y, k2)]))
      : typeof x === 'string' && !NAME_KEYS.has(k) ? '' : x);
  const forgetReports = () => { try { for (const k of Object.keys(localStorage)) if (k.startsWith('dibs:/api/')) localStorage.removeItem(k); } catch {} };
  const statsPath = () => `/api/stats?since=${statsSpan}${chosen ? `&agent=${encodeURIComponent(chosen)}` : ''}`;
  const histPath = () => `/api/history?since=${histSpan}`;
  const TODAY = '/api/history?since=1d';
  function kept(path) {
    const hit = cache.get(path);
    if (hit) return hit.v;
    if (!STORED.test(path)) return null;
    try {
      const x = JSON.parse(localStorage.getItem(`dibs:${path}`));
      if (x && !(Date.now() - x.at < STORED_FOR)) { localStorage.removeItem(`dibs:${path}`); return null; }
      // Kept from an earlier visit: it draws now and counts as stale, so it's asked for again.
      if (x?.v) { cache.set(path, { v: x.v, at: 0 }); return x.v; }
    } catch {}
    return null;
  }
  function pull(path, maxAge = FRESH_MS) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < maxAge) return Promise.resolve(hit.v);
    if (inflight.has(path)) return inflight.get(path);
    const p = get(path).then(v => {
      cache.set(path, { v, at: Date.now() });
      if (STORED.test(path)) {
        try { localStorage.setItem(`dibs:${path}`, JSON.stringify({ at: Date.now(), v: numbersAndNames(v) })); } catch {}
      }
      return v;
    }).finally(() => inflight.delete(path));
    inflight.set(path, p);
    return p;
  }
  // What each view reads besides the board, and how fresh it has to be.
  function needs(v) {
    // Now with no agents yet says whether the hook is set up.
    if (v === 'now') return [[TODAY, REPORT_MS], ['/api/spend', FRESH_MS], ...(away ? [[recapPath(), REPORT_MS]] : []), ...(data && !data.agents.length && !remote() ? [['/api/settings', FRESH_MS]] : [])];
    if (v === 'schedule') return [[TODAY, REPORT_MS]];
    if (v === 'questions') return [['/api/questions', FRESH_MS], ['/api/decisions', FRESH_MS]];
    if (v === 'progress') return data?.postsApart ? [['/api/posts', FRESH_MS]] : [];
    if (v === 'messages') return [['/api/threads', FRESH_MS], ['/api/questions', FRESH_MS]];
    if (v === 'later') return [['/api/later', FRESH_MS]];
    if (v === 'envs') return [['/api/envs', FRESH_MS]];
    if (v === 'machines') return [['/api/machines', FRESH_MS], ...(T.remote ? [] : [['/api/machines/pairs', FRESH_MS]])];
    if (v === 'stats') return [[statsPath(), REPORT_MS]];
    if (v === 'history') return [[histPath(), REPORT_MS]];
    if (v === 'settings') return [['/api/settings', FRESH_MS], ['/api/secrets', FRESH_MS], ...(T.remote ? [] : [['/api/paired', FRESH_MS], ['/api/accounts', FRESH_MS]])];
    return [];
  }
  // The open view's data, asked for when it's stale; drawn again once it lands.
  async function refresh(v = view, force = false) {
    const asks = needs(v).map(([path, age]) => pull(path, force ? 0 : age));
    if (!asks.length) return;
    const r = await Promise.allSettled(asks);
    const bad = r.find(x => x.status === 'rejected')?.reason;
    if (bad && bad.message !== 'signed out' && v === view) toast(`Couldn't load ${TITLES[v] || v}: ${bad.message}`, true);
    if (v === view) render();
  }
  // Another view's data, fetched quietly ahead of a click that's likely to come.
  const prefetch = v => { if (VIEWS.includes(v) && signedIn()) needs(v).forEach(([path, age]) => pull(path, age).catch(() => {})); };
  const side = {
    get questions() { return kept('/api/questions'); },
    get decisions() { return kept('/api/decisions'); },
    get posts() { return data?.postsApart ? kept('/api/posts') : data?.posts; },
    get threads() { return kept('/api/threads'); },
    get later() { return kept('/api/later'); },
    get envs() { return kept('/api/envs'); },
    get recap() { return away ? kept(recapPath()) : null; },
    get spend() { return kept('/api/spend'); },
    get machines() { return kept('/api/machines'); },
    get pairs() { return kept('/api/machines/pairs'); },
    get stats() { return kept(statsPath()); },
    get history() { return kept(histPath()); },
    get settings() { return kept('/api/settings'); },
    get paired() { return kept('/api/paired'); },
    get secrets() { return kept('/api/secrets'); },
    get accounts() { return kept('/api/accounts'); },
    get today() { return kept(TODAY); },
  };

  function parseHash() {
    const [v, ...rest] = decodeURIComponent(location.hash.slice(1)).split('/');
    return VIEWS.includes(v) ? [v, rest.join('/')] : v ? ['now', [v, ...rest].join('/')] : ['home', ''];
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(cls, text, fn) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  // One of dibs's own icons (web/icons.svg, which app/icons.mjs writes). The words beside it say what it means.
  function icon(name, cls = '') {
    const s = svg('svg', { class: `i ${cls}`.trim(), 'aria-hidden': 'true' });
    s.append(svg('use', { href: `/web/icons.svg#${name}` }));
    return s;
  }
  const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // How far a running job says it is, to lead its times: "40% done, ". Never 100% before it is.
  const doneOf = j => (j.progress ? `${j.progress.pct >= 100 ? 100 : j.progress.pct < 1 ? 'under 1' : Math.floor(j.progress.pct)}% done, ` : '');
  const dayName = t => new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric' });
  function ago(ms) {
    const m = Math.round(ms / 6e4);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h ${m % 60 ? `${m % 60}m ` : ''}ago` : `${Math.floor(h / 24)}d ago`;
  }
  function inFor(ms) {
    const m = Math.round(ms / 6e4);
    return m < 60 ? `${Math.max(1, m)}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
  }
  // A span as a person says it: 40s, 12m, 3h 20m, 31h.
  function span(ms) {
    if (ms == null) return '-';
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 10 ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${h}h`;
  }
  const pct = x => (x == null ? '-' : `${Math.round(x * 100)}%`);
  const gb = b => (b == null ? '?' : `${(b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)} GB`);
  // The Mac app's names for each pace (Speed in app/Dibs/Models/Settings.swift).
  const NAMES = { quiet: 'Calm', normal: 'Normal', max: 'Fast', off: 'Off' };
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

  // The dot colors are the Mac app's: red has a job running now, yellow is waiting
  // its turn, green is busy and fine (posting, nothing queued), a red ring is blocked.
  function stateOf(a, now) {
    if (a.tasks.some(k => k.state === 'blocked' && k.last === a.lastPost?.at)) return 'blocked';
    if (a.jobs.some(j => j.state === 'running' || j.state === 'paused')) return 'running';
    if (a.jobs.length) return 'waiting';
    if (a.lastPost && now - a.lastPost.at < FRESH) return 'busy';
    // A commit or a passing suite dibs saw is as good a sign of work as a post.
    if (a.trail?.length && now - a.trail.at(-1).at < FRESH) return 'busy';
    return 'idle';
  }

  async function get(path) {
    const r = await T.fetchApi('GET', path);
    if (r.status === 401) { unauthorized(); throw new Error('signed out'); }
    if (r.status !== 200) throw new Error(r.json?.error || `the server answered ${r.status}`);
    return r.json;
  }
  // Every change goes through here: the server runs the CLI as you, and says what it did.
  // on: the other computer it's for, on a Home that shows several.
  async function post(path, body, key, on = null) {
    if (key) { busy.add(key); renderView(); }
    try {
      const r = await (on ? others.get(on).t : T).fetchApi('POST', path, body || {});
      if (r.status === 401 && !on) { unauthorized(); return null; }
      const j = r.json || {};
      if (r.status !== 200) { toast(j.error || `That didn't work (${r.status}).`, true); return { error: j.error || '', status: r.status }; }
      if (j.said) toast(j.said.split('\n').filter(Boolean).slice(-1)[0]);
      return j;
    } catch (e) {
      // Face ID cancelled or failed: nothing left this browser.
      if (e.code === 'uv') { toast(e.message, true); return null; }
      // Through the relay a call can be lost after the Mac got it: say so, as for a CLI timeout.
      toast(`Couldn't reach dibs (${e.message}). ${T.remote ? 'It may or may not have happened; look before trying again.' : 'Nothing changed.'}`, true);
      return null;
    } finally {
      if (key) busy.delete(key);
      load();
      refresh(view, true);
    }
  }

  let toastTimer = 0;
  // Pinned to the window's foot, wherever the person is scrolled. A popover sits in the top
  // layer, and shown again it goes above a sheet or the palette opened since.
  function toast(text, bad = false) {
    const t = $('toast');
    t.textContent = text;
    t.classList.toggle('bad', bad);
    t.hidden = false;
    if (t.showPopover) { try { t.hidePopover(); } catch {} try { t.showPopover(); } catch {} }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; try { t.hidePopover?.(); } catch {} }, bad ? 12000 : 6000);
  }

  async function load() {
    clearTimeout(timer);
    boardLoading = true;
    try {
      if (!signedIn()) return signin(true);
      if (view === 'home') loadOthers();
      if (view === 'home' && await loadHome()) return;
      // The posts come apart from the board (src/web.mjs), for the Progress view alone; a Mac from
      // before that ignores ?posts=0 and sends them in the board, as it always did.
      data = await get('/api/board?posts=0');
      note = null;
      signin(false);
      render();
      refresh();
      // The likeliest next click: a question or a note waiting on the person.
      if (data.questions) prefetch('questions');
      if (data.notes) prefetch('messages');
    } catch (e) {
      if (e.message !== 'signed out') say(`Can't reach dibs web (${e.message}). Retrying.`, true);
    } finally {
      boardLoading = false;
      clearTimeout(timer);
      if (!document.hidden && signedIn()) { timer = setTimeout(load, POLL); hear(); }
    }
  }
  // A message or a question is drawn as it's sent: this call is answered when there's one, not before. It
  // ends on any trouble, and the next load starts it again. An older dibs doesn't know it.
  let heard = null, hearing = false;
  async function hear() {
    if (hearing) return;
    hearing = true;
    try {
      while (!document.hidden && signedIn()) {
        const at = Date.now();
        const r = await T.fetchApi('GET', `/api/changes${heard ? `?v=${heard}` : ''}`);
        if (r.status !== 200) break;
        const news = heard && r.json.v !== heard;
        heard = r.json.v;
        if (news) { if (view === 'home') load(); else refresh(view, true); }
        if (Date.now() - at < 300) await new Promise(done => setTimeout(done, 300));
      }
    } catch {} finally { hearing = false; }
  }

  // The line above the title: what the page waits on while it does, else the day, time and Mac.
  function say(text, wait = false) {
    note = text ? { text, wait } : null;
    drawHead();
  }
  function drawHead() {
    const e = $('eyebrow');
    const all = view === 'home' && others.size ? everywhere() : null;
    const at = t => `${new Date(t).toLocaleDateString([], { weekday: 'long' })}, ${clock(t)}  ·  `;
    // Home shows every computer that answers, and says in the list which one doesn't.
    const text = all ? `${at(all.now)}${all.computers.join(' and ')}` : note ? note.text
      : said() ? `${at(nowAt())}${others.size ? '' : said().computer || said().name || 'this Mac'}` : '';
    // Set only when it changes: the list of computers beside it stays open under a finger.
    if (e.firstChild?.nodeType !== Node.TEXT_NODE) e.prepend('');
    if (e.firstChild.data !== text) e.firstChild.data = text;
    e.classList.toggle('busy', !all && !!note?.wait);
    // Every other view is one computer's: with several, its name there switches to another's.
    const names = view === 'home' || !others.size || !here ? []
      : [[here.mid, said()?.computer || said()?.name || here.name || 'This one'], ...[...others.values()].map(o => [o.mid, o.name || 'Another computer'])];
    const sig = JSON.stringify([view, names]), was = $('where');
    if ((was?.dataset.sig ?? '') !== (names.length ? sig : '')) {
      was?.remove();
      if (names.length) {
        const s = el('select', 'where');
        s.id = 'where';
        s.dataset.sig = sig;
        s.setAttribute('aria-label', 'Computer');
        for (const [mid, name] of names) s.append(new Option(name, mid));
        s.addEventListener('change', () => location.assign(`/?m=${encodeURIComponent(s.value)}#${view}`));
        e.append(s);
      }
    }
    // Nothing to draw yet: the jobs list says it's coming.
    if (view === 'home') { if (!brief && !$('v-home').childElementCount) $('v-home').append(loading('Waiting for your computer')); return; }
    if (!data && note?.wait && !$('timeline').childElementCount) $('timeline').append(loading('Waiting for the board from your Mac'));
  }

  function signin(show, detail) {
    $('signin').hidden = !show;
    $('app').hidden = show;
    if (!show) return;
    // Signed out, unpaired or forgotten: the kept reports go too, and what this tab holds.
    forgetReports();
    cache.clear();
    // In the Mac app's window (app/Dibs/Views/PageView.swift) the app has the code, so nobody types one.
    if (!T.remote) { window.webkit?.messageHandlers?.dibs?.postMessage('signin'); return $('code').focus(); }
    // Away from this Mac: the code dibs pair --remote shows beside its QR code, typed here.
    const f = $('signin-form');
    f.querySelector('h1').textContent = 'Pair this browser';
    f.querySelector('p').replaceChildren('Run ', el('code', null, 'dibs pair --remote'), ' on your Mac. Scan its QR code with your phone, or type its code here.');
    f.querySelector('label').textContent = 'Type the code from your Mac';
    $('code').placeholder = '7KQM-2XRP-9DHT';
    f.querySelector('button').textContent = 'Pair';
    $('signin-error').textContent = detail ? `${detail[0].toUpperCase()}${detail.slice(1)}${/[.?)]$/.test(detail) ? '' : '.'}` : '';
    $('account-way').hidden = false;
    $('code').focus();
  }
  // The code as it's typed or pasted: 7KQM-2XRP-9DHT, grouped by fours.
  $('code').addEventListener('input', e => {
    if (!T.remote) return;
    const x = e.target, raw = x.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12);
    const shown = raw.replace(/(.{4})(?=.)/g, '$1-');
    if (shown !== x.value) x.value = shown;
  });
  T.onState(({ state, detail }) => {
    // A link from dibs pair --remote --allow-talk: the talking key is made on the person's tap.
    $('talksetup').hidden = state !== 'talk-setup';
    if (state === 'talk-setup') { $('signin').hidden = true; $('app').hidden = true; return $('talk-yes').focus(); }
    if (state === 'unpaired' || state === 'error') return signin(true, detail);
    if (!['offline', 'connecting', 'pairing', 'ready'].includes(state)) return;
    // A paired Mac was found, or a typed code is pairing: the app shows at once, saying what it waits on.
    if ($('app').hidden && ($('signin').hidden || state === 'pairing')) signin(false);
    if (state === 'ready') {
      if (!data) say('Loading the board from your Mac.', true);
      // The first load is usually under way already, its call sent with the handshake.
      if (!boardLoading) load();
    } else if (!data || state === 'offline') {
      say(state === 'pairing' ? 'Pairing with your Mac.' : detail ? `${detail[0].toUpperCase()}${detail.slice(1)}${/[.?)]$/.test(detail) ? '' : '.'}` : 'Connecting to your Mac.', state !== 'offline');
    }
  });

  function go(v, who = chosen) {
    const changed = v !== view || who !== chosen;
    // Home and the rest poll different things: the one just opened doesn't wait for the next poll.
    const other = (v === 'home') !== (view === 'home');
    view = v;
    chosen = who;
    history.replaceState(null, '', `#${encodeURIComponent(view)}${chosen ? `/${encodeURIComponent(chosen)}` : ''}`);
    shown = FEED_STEP;
    if (v !== 'messages') seen = { to: null, at: 0 };
    if (changed) document.querySelector('.panel')?.scrollTo?.(0, 0);
    // Drawn now from what's kept; fresh data follows.
    drawMenu();
    render();
    if (other) load();
    refresh();
  }

  function render() {
    if (view === 'home') return home();
    if (!data) return coming();
    const now = data.now;
    const agents = data.agents;
    if (chosen && view === 'now' && !agents.some(a => a.who === chosen) && !side.stats?.agents?.some(a => a.who === chosen)) chosen = '';

    // Rail: the views, then the agents.
    const jobs = agents.flatMap(a => a.jobs);
    const running = jobs.filter(j => j.state !== 'waiting').length;
    const asks = side.questions ? side.questions.open : data.questions;
    setCount('c-now', jobs.length);
    setCount('c-jobs', jobs.length);
    setCount('c-questions', asks, true);
    setCount('c-messages', side.threads ? side.threads.threads.reduce((n, t) => n + t.unread, 0) : data.notes || 0);
    setCount('c-queues', jobs.filter(j => j.state === 'waiting' && !isLock(j)).length);
    setCount('c-later', (side.later || data.later).filter(j => j.state === 'scheduled').length);
    $('agent-count').textContent = agents.length ? String(agents.length) : '';
    $('agent-list').replaceChildren(...agents.map(a => {
      const b = el('button', 'rail-row');
      b.dataset.agent = a.who;
      b.setAttribute('aria-current', String(a.who === chosen));
      b.append(el('span', `dot ${stateOf(a, now)}`), el('span', 'rail-name', ownedName(a.who, a.owner)));
      const n = a.jobs.length;
      // Listening: a message to it wakes it now (dibs listen), so it reads first when there's no job.
      const seen = a.trail?.at(-1);
      b.append(el('span', 'rail-meta', n ? `${n} job${n > 1 ? 's' : ''}` : a.listening ? 'listening' : a.lastPost ? ago(now - a.lastPost.at) : seen ? ago(now - seen.at) : ''));
      b.title = [a.lastPost && `Last post ${ago(now - a.lastPost.at)}: ${a.lastPost.text}`, seen && `Seen by dibs ${ago(now - seen.at)}: ${seen.text}`].filter(Boolean).join('\n') || a.who;
      return b;
    }));
    document.querySelector('.rail-row[data-agent=""]').setAttribute('aria-current', String(!chosen));
    meters(data.machine);
    drawMenu();

    drawHead();
    // The banners are about what runs now; other views have their own words and the rail's counts.
    $('asks').hidden = !asks || view !== 'now';
    $('asks').replaceChildren();
    if (asks && view === 'now') {
      // The Mac app's words: who asked, and the question itself when there's one.
      const first = side.questions?.questions.find(x => x.state === 'open');
      const who = first && (first.agent || first.who);
      const text = !first ? `${asks} question${asks > 1 ? 's' : ''} from agents ${asks > 1 ? 'are' : 'is'} waiting for you.`
        : asks === 1 ? `1 question from ${who} is waiting for you: ${first.text}` : `${asks} questions from agents are waiting for you, the first from ${who}.`;
      $('asks').append(el('span', 'asks-text', text), button('btn primary', canTalk() ? 'Answer' : 'See it', () => go('questions')));
    }
    $('hold').hidden = !data.hold || view !== 'now';
    $('hold').replaceChildren();
    // dibs halt: someone held every new job. Said in full, with the way to lift it here.
    const h = data.halt;
    if (h) {
      $('hold').append(el('span', 'asks-text', `No new dibs job starts ${h.until ? `until ${clock(h.until)}` : "until it's lifted"} (set by ${h.by || 'you'}${h.reason ? `: "${h.reason}"` : ''}). Jobs already running go on.`));
      if (canTalk()) $('hold').append(button('btn', 'Lift it now', () => post('/api/halt/off', {}, 'halt')));
    } else if (data.trouble) {
      $('hold').hidden ||= !data.pause;
      $('hold').textContent = data.pause;
    } else if (data.hold) $('hold').textContent = `Nothing new starts until ${data.hold}`;
    document.title = running ? `dibs (${running} running)` : 'dibs';
    renderView();
  }

  // Opened from Home, which doesn't read the board: the view's name and that it's on its way.
  function coming() {
    drawMenu();
    for (const v of VIEWS) $(`v-${v}`).hidden = v !== view;
    $('title').textContent = TITLES[view];
    $('title').classList.remove('hot');
    $('summary').replaceChildren();
    const box = view === 'now' ? $('timeline') : $(`v-${view}`);
    if (!box.childElementCount) box.append(loading(`Loading ${TITLES[view].toLowerCase()}`));
  }

  // A count on the rail: a red pill when it waits on the person, a quiet one otherwise.
  function setCount(id, n, loud = false) {
    const e = $(id);
    e.textContent = n ? String(n) : '';
    e.className = n ? `rail-meta count-pill${loud ? ' hot' : ''}` : 'rail-meta';
  }

  // Views that only change when their own data does are drawn again only then,
  // not on every poll of the board.
  let drawn = null;
  function renderView() {
    if (view === 'home') return home();
    if (!data) return;
    for (const v of VIEWS) $(`v-${v}`).hidden = v !== view;
    // A run sheet (runSheet) has no job to redraw.
    if ($('job').open && sheetJob != null) drawSheet();
    if (view !== 'now') $('title').classList.remove('hot');
    if (LIVE.includes(view)) {
      $('title').textContent = TITLES[view];
      if (view === 'now') return now();
      $('summary').replaceChildren();
      return keep($(`v-${view}`), () => (view === 'progress' ? progressView() : view === 'queues' ? queuesView() : scheduleView()));
    }
    const own = { questions: side.questions, messages: side.threads, stats: side.stats, later: side.later, envs: side.envs, history: side.history, settings: side.settings, machines: side.machines }[view];
    const sig = [view, chosen, thread, streamFor, openAsk, view === 'messages' ? side.questions?.questions.map(x => x.id + x.state).join() : '', view === 'questions' ? (side.decisions?.decisions || []).map(x => x.id + (x.revoked ? 'r' : '')).join() + confirmRevoke : '', statsSpan, histSpan, heatKind, lastW, [...busy].join(), confirmLater, view === 'machines' ? JSON.stringify([side.pairs, machineCode, kickArmed]) : ''].join('|');
    if (drawn && drawn.own === own && drawn.sig === sig && own) return;
    drawn = { own, sig };
    $('title').textContent = view === 'stats' && chosen ? chosen : TITLES[view];
    $('summary').replaceChildren();
    keep($(`v-${view}`), () => {
      if (view === 'questions') return questions();
      if (view === 'messages') return messages();
      if (view === 'stats') return stats();
      if (view === 'later') return later();
      if (view === 'envs') return envsView();
      if (view === 'history') return pastView();
      if (view === 'settings') return settings();
      if (view === 'machines') return machinesView();
    });
  }

  // Sent: the box empties, whichever copy of it a redraw left on the page.
  function forget(name) { for (const i of document.querySelectorAll(`[data-keep="${CSS.escape(name)}"]`)) i.value = ''; }

  // Redrawing a view keeps what you were typing, where your cursor was, and how far
  // up a conversation you had scrolled.
  function keep(box, draw) {
    const was = new Map();
    for (const i of box.querySelectorAll('[data-keep]')) was.set(i.dataset.keep, { value: i.value, focus: document.activeElement === i, a: i.selectionStart, b: i.selectionEnd });
    const log = box.querySelector('.msgs');
    const up = log && log.scrollTop + log.clientHeight < log.scrollHeight - 40 ? log.scrollTop : null;
    draw();
    for (const i of box.querySelectorAll('[data-keep]')) {
      const w = was.get(i.dataset.keep);
      if (!w) continue;
      i.value = w.value;
      if (w.focus) { i.focus(); try { i.setSelectionRange(w.a, w.b); } catch {} }
    }
    const log2 = box.querySelector('.msgs');
    if (log2 && up != null) requestAnimationFrame(() => { log2.scrollTop = up; });
  }

  // ---- Home ----------------------------------------------------------------
  // For someone with ten agents and no time for ten threads (src/brief.mjs): what only they can do,
  // then the threads they started, one line each, with the agents those started folded under them,
  // then what got finished.

  // Four places in the menu. Everything about jobs is one of them, with its screens as tabs across the top,
  // and one that would be empty isn't there.
  const FRONT = ['home', 'messages', 'settings'];
  function drawMenu() {
    const jobs = !FRONT.includes(view);
    for (const id of ['screens', 'rail-agents', 'rail-foot']) $(id).hidden = !jobs;
    for (const b of document.querySelectorAll('.view[data-view]')) b.setAttribute('aria-current', String(b.dataset.view === view || (jobs && b.dataset.view === 'now' && !b.classList.contains('screen'))));
    const none = { questions: !$('c-questions').textContent, later: !$('c-later').textContent, machines: data?.group === false, envs: data?.envs === 0 };
    for (const b of document.querySelectorAll('.screen')) b.hidden = !!none[b.dataset.view] && b.dataset.view !== view;
    edges();
  }

  const NO_BRIEF = [403, 404];
  // True once Home has what it shows. A dibs from before /api/brief has no Home: the page opens on
  // Jobs, as it did.
  async function loadHome() {
    const r = await T.fetchApi('GET', `/api/brief${away ? `?since=${away}` : ''}`);
    if (r.status === 401) { unauthorized(); throw new Error('signed out'); }
    // An older dibs doesn't know the call, and through the relay it refuses what it doesn't know.
    if (NO_BRIEF.includes(r.status)) {
      homeless = true;
      document.querySelector('[data-view="home"]').hidden = true;
      if (view === 'home') { view = 'now'; drawMenu(); }
      return false;
    }
    if (r.status !== 200) throw new Error(r.json?.error || `the server answered ${r.status}`);
    brief = r.json;
    note = null;
    signin(false);
    if (view === 'home') home();
    return view === 'home';
  }

  // ---- The person's other computers, on the same Home ----
  // app.dibs.cc reaches every Mac on the account, each over its own encrypted connection
  // (web/transport.js others()). One list, so nobody has to remember which Mac an agent is on.
  const others = new Map();
  let here = null, othersTimer = 0;
  async function loadOthers() {
    clearTimeout(othersTimer);
    if (!T.others) return;
    const list = await T.others().catch(() => []);
    here = await T.here().catch(() => null);
    for (const mid of [...others.keys()]) if (!list.some(x => x.mid === mid)) others.delete(mid);
    for (const x of list) {
      let o = others.get(x.mid);
      if (!o) others.set(x.mid, o = { mid: x.mid, t: x.t, name: x.name, brief: null, off: null, asking: false });
      if (o.asking) continue;
      o.asking = true;
      // Each answers in its own time: one that's asleep never holds up the rest, and says so at once.
      o.t.fetchApi('GET', `/api/brief${away ? `?since=${away}` : ''}`)
        .then(r => { if (r.status === 200) { o.brief = r.json; o.name = r.json.computer || o.name; } o.off = r.status === 200 ? null : NO_BRIEF.includes(r.status) ? 'old' : 'away'; })
        .catch(() => { o.off = 'away'; })
        .finally(() => { o.asking = false; if (view === 'home') home(); });
    }
    if (list.length && !document.hidden) othersTimer = setTimeout(() => { if (view === 'home') loadOthers(); }, POLL);
    if (view !== 'home') drawHead();
  }
  // What Home shows: this computer's list, and the others' put into it. on: which other computer a
  // thing is on (none: this one). place: its name, only once there's more than one to tell apart.
  function everywhere() {
    // "Sam's Mac mini" is "Mac mini" to Sam, unless there are two of those.
    const short = x => x.replace(/^\S+['\u2019]s (?=\S)/, '');
    const full = [brief?.computer || here?.name, ...[...others.values()].map(o => o.name)].filter(Boolean);
    const named = o => (!o.name ? 'One of your computers' : full.filter(x => short(x) === short(o.name)).length > 1 ? o.name : short(o.name));
    const mine = { brief, name: brief?.computer || here?.name, off: T.state?.state === 'offline' ? 'away' : null };
    const list = [mine, ...others.values()];
    const all = list.filter(o => o.brief && (!o.off || !others.size));
    if (!all.length) return null;
    // Each computer's clock is its own, so its times are moved onto the first one's.
    const now = all[0].brief.now;
    const from = (o, xs) => xs.map(x => ({ ...x, ...(o.mid && { on: o.mid }), ...(others.size && { place: named(o) }),
      ...(x.at && { at: x.at + now - o.brief.now }), ...(x.asked && { asked: x.asked + now - o.brief.now }) }));
    const every = pick => all.flatMap(o => from(o, pick(o.brief)));
    const latest = (x, y) => y.at - x.at;
    return { now, since: all[0].brief.since, computers: all.map(named), off: others.size ? list.filter(o => o.off).map(o => ({ name: named(o), why: o.off })) : [],
      needs: every(b => b.needs), threads: every(b => b.threads).sort(latest), strays: every(b => b.strays), finished: every(b => b.finished).sort(latest).slice(0, 4) };
  }
  // Each computer counts its own questions and notes, so q12 on one isn't q12 on another.
  const gone = n => `${n.on || ''}${n.id}`;
  const talksTo = x => (x.on ? others.get(x.on)?.brief?.canTalk === true : canTalk());
  const actsOn = x => (x.on ? others.get(x.on)?.brief?.canAct === true : canAct());
  // An agent's conversation, on the computer it's on.
  function openThread(x, who) {
    if (x.on) return location.assign(`/?m=${encodeURIComponent(x.on)}#messages/${encodeURIComponent(who)}`);
    thread = who;
    go('messages', who);
  }

  const STATE = { working: 'Working', waiting: 'Waiting for its turn', stuck: 'Stuck', ready: 'Standing by', idle: 'Done for now' };
  // Minutes and hours in words: "5m" makes someone stop and read it as metres.
  function agoWords(ms) {
    const m = Math.round(ms / 6e4), h = Math.round(ms / 36e5);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : h < 24 ? `${h} hr ago` : ms < 2 * 864e5 ? 'yesterday' : `${Math.floor(ms / 864e5)} days ago`;
  }
  const HOME_DOT = { working: 'busy', waiting: 'waiting', stuck: 'blocked', ready: 'idle', idle: 'idle' };
  const unfolded = new Set();
  let homeSig = '', homeless = false;
  function home() {
    drawMenu();
    for (const v of VIEWS) $(`v-${v}`).hidden = v !== 'home';
    for (const id of ['asks', 'hold']) $(id).hidden = true;
    drawHead();
    const all = everywhere();
    if (!all) { $('title').textContent = 'Home'; $('title').classList.remove('hot'); $('summary').replaceChildren(); return; }
    const needs = all.needs.filter(n => !gotIt.has(gone(n)));
    setCount('c-home', needs.length, true);
    document.title = needs.length ? `dibs (${needs.length})` : 'dibs';
    // Drawn again only when something on it changed, so nothing moves under a finger or a cursor.
    const sig = JSON.stringify([{ ...all, now: Math.floor(all.now / 6e4) }, [...unfolded], [...busy], needs.length]);
    if (sig === homeSig) return;
    homeSig = sig;
    $('title').textContent = needs.length ? `${plural(needs.length, 'thing')} need${needs.length === 1 ? 's' : ''} you` : 'Nothing needs you';
    $('title').classList.toggle('hot', needs.length > 0);
    $('summary').textContent = homeLine(all);
    const at = document.activeElement?.dataset?.k;
    keep($('v-home'), () => $('v-home').replaceChildren(...homeParts(all, needs)));
    if (at) $('v-home').querySelector(`[data-k="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  function homeLine(all) {
    const n = all.threads.length, on = all.threads.filter(x => x.state !== 'idle' && x.state !== 'ready').length;
    if (!n && !all.strays.length) return 'No agents are working. They show up here once they run something through dibs.';
    if (!n) return '';
    if (n === 1) return on ? 'Your agent is working.' : 'Your agent is done for now.';
    return !on ? 'Your agents are all done for now.' : on === n ? `Your ${n} agents are working.` : `${on} of your ${n} agents ${on === 1 ? 'is' : 'are'} working.`;
  }

  function homeParts(all, needs) {
    const out = [];
    const part = (title, ...body) => { const s = el('section'); if (title) s.append(el('h2', 'home-h', title)); s.append(...body); out.push(s); };
    if (needs.length) part('', ...needs.map(needCard));
    if (all.threads.length || all.strays.length || all.off.length) {
      const l = el('ul', 'home-list');
      l.append(...all.threads.map(x => threadRow(x, all.now)));
      if (all.strays.length) { const li = el('li', 'home-row'); li.append(...folding('strays', plural(all.strays.length, `${all.threads.length ? 'other ' : ''}agent`), all.strays, all.now)); l.append(li); }
      for (const o of all.off) l.append(el('li', 'home-row home-off', o.why === 'old' ? `${o.name} has an older dibs, so its agents aren't here. Update dibs on it.` : `${o.name} is asleep or offline, so its agents aren't here.`));
      part('Latest from your agents', l);
    }
    if (all.finished.length) {
      const l = el('ul', 'home-list');
      for (const f of all.finished) {
        const li = el('li', 'home-row'), top = el('div', 'home-top');
        top.append(el('b', 'home-name', f.who), when(f, all.now));
        li.append(top, el('p', 'home-text', f.text));
        l.append(li);
      }
      part(all.since ? 'Finished while you were away' : 'Finished today', l);
    }
    if (brief?.alone && !T.remote && !noPhone()) part('', phoneCard());
    return out;
  }

  // Until a phone is connected, Home on the computer itself offers it: the same code as dibs connect.
  const NO_PHONE = 'dibs:no-phone';
  const noPhone = () => { try { return localStorage.getItem(NO_PHONE) === '1'; } catch { return false; } };
  function phoneCard() {
    const card = el('article', 'need card phone-card'), acts = el('div', 'need-acts');
    const live = remotePair && Date.now() - remotePair.at < 10 * 6e4;
    card.append(el('h3', 'home-need', 'Answer your agents from your phone'));
    if (live) {
      const row = el('div', 'phone-code'), words = el('div');
      words.append(el('p', 'home-text', 'Point your phone\'s camera at this.'), el('p', 'home-how', `It works once, until ${clock(remotePair.at + 10 * 6e4)}.`));
      row.append(qrSvg(remotePair.qr), words);
      card.append(row);
    } else {
      const b = button('btn primary', remotePair ? 'New code' : 'Connect my phone', async () => {
        const r = await post('/api/pair/remote', { act: false, talk: true }, 'pair-remote');
        if (r?.link) { remotePair = { ...r, at: Date.now() }; homeSig = ''; home(); }
      });
      b.disabled = busy.has('pair-remote');
      acts.append(b);
    }
    acts.append(button('home-hide', 'Not now', () => { try { localStorage.setItem(NO_PHONE, '1'); } catch {} homeSig = ''; home(); }));
    card.append(acts);
    return card;
  }
  // When, and on which computer when there are several.
  const when = (x, now) => el('span', 'home-when', [x.place, x.at && agoWords(now - x.at)].filter(Boolean).join(', '));

  // One thing only the person can do, said once, with the way to do it right there.
  function needCard(n) {
    if (n.kind === 'question') return questionCard(n);
    if (n.kind === 'ask') return answerCard(n);
    const card = el('article', 'need card'), acts = el('div', 'need-acts');
    const line = (title, detail) => { card.append(el('h3', 'home-need', title)); if (detail) card.append(el('p', 'home-text', detail)); };
    // Beside the buttons, or beside the title when there's nothing to press.
    const hide = () => {
      const b = button('home-hide', 'Hide', () => hideNeed(n));
      if (acts.childElementCount) return acts.append(b);
      const top = el('div', 'home-by'), title = card.querySelector('h3');
      title.replaceWith(top);
      top.append(title, b);
    };
    if (n.kind === 'halt') {
      line(n.place ? `${n.text} on ${n.place}` : n.text, n.detail);
      if (talksTo(n)) { const b = button('btn primary', 'Lift it', () => post('/api/halt/off', {}, 'halt', n.on)); b.disabled = busy.has('halt'); acts.append(b); }
    } else if (n.kind === 'disk') {
      line(`${n.place || brief?.computer || 'This computer'} is almost full`, n.detail);
      hide();
    } else if (n.kind === 'dibs') {
      line(n.text, n.detail);
      hide();
    } else {
      card.append(askedBy(n));
      line(n.text, '');
      acts.append(button('btn primary', n.kind === 'poll' ? 'Vote' : 'Open', () => openThread(n, n.who)));
      if (n.kind !== 'poll') hide();
    }
    if (acts.childElementCount) card.append(acts);
    return card;
  }
  // Gone here at once, and from the person's other screens when this one may say so (dibs pending clear).
  function hideNeed(n) {
    clearNeed(gone(n));
    const machine = n.kind === 'dibs' || n.kind === 'disk';
    if (machine ? actsOn(n) : talksTo(n)) post(machine ? '/api/alerts/dismiss' : '/api/pending/clear', { id: n.id }, null, n.on);
  }
  function askedBy(n) {
    const p = el('p', 'home-by');
    p.append(el('b', null, n.who), when(n, everywhere().now));
    return p;
  }

  // What an agent asked as it ended its turn, answered here: the answer goes to it as a message, with
  // the question, since it may have done plenty since. One that isn't running or listening wouldn't
  // see it, so then it says where to answer.
  const YES_NO = /^(can|should|may|shall|is|are|do|does|did|will|would|want|ok|okay|ready)\b/i;
  function answerCard(n) {
    const card = el('article', 'need card'), key = `answer-${n.on || ''}${n.who}`;
    card.append(askedBy(n));
    const one = n.all.length === 1 && !n.more ? n.all[0] : null;
    const q = (tag, x) => { const e = el(tag, 'home-need', x.text); if (x.then) e.append(el('span', 'home-then', x.then)); return e; };
    if (one) card.append(q('h3', one));
    else { const l = el('ol', 'home-asks'); l.append(...n.all.map(x => q('li', x))); card.append(l); }
    if (n.more) card.append(el('p', 'home-text', `And ${plural(n.more, 'more question')} in its thread.`));
    const acts = el('div', 'need-acts');
    const hide = button('home-hide', 'Hide', () => hideNeed(n));
    if (!n.hears || !talksTo(n)) {
      card.append(el('p', 'home-text', n.hears ? `Answer this on ${n.place || 'your computer'}.` : 'Open its own thread to answer. It isn\'t running, so it wouldn\'t see a reply from here.'));
      acts.append(hide);
      card.append(acts);
      return card;
    }
    const send = async words => {
      const about = one ? `You asked: "${one.text}" ` : `You asked ${n.all.length + n.more} things, starting with "${n.all[0].text}" `;
      const r = await post('/api/tell', { to: n.who, text: `${about}My answer: ${words}` }, key, n.on);
      if (r && !r.error) { forget(key); clearNeed(gone(n)); }
    };
    if (one && YES_NO.test(one.text) && !/ or /.test(one.text)) for (const w of ['Yes', 'No']) { const b = button(`btn${w === 'Yes' ? ' primary' : ''}`, w, () => send(w)); b.disabled = busy.has(key); acts.append(b); }
    const form = sayForm(key, n.who, acts.childElementCount > 0, send);
    // The quick answers first, then words. Hide keeps away from both.
    if (acts.childElementCount) { acts.append(hide); card.append(acts, form); }
    else { form.append(hide); card.append(form); }
    return card;
  }

  // A question asked through dibs: the same card, with the agent's own choices on it.
  function questionCard(n) {
    const card = el('article', 'need card'), key = `answer-${n.on || ''}#${n.questionId}`, to = `/api/questions/${n.questionId}`;
    const h = el('h3', 'home-need', n.text || 'The agent sent no question with this.');
    const then = [n.why, n.recommend && `It would pick ${n.recommend}.`].filter(Boolean).join(' ');
    if (then) h.append(el('span', 'home-then', then));
    card.append(askedBy(n), h);
    if (n.cantUndo) card.append(el('p', 'home-text home-undo', `Can't be undone: ${n.cantUndo}`));
    if (!talksTo(n)) { card.append(el('p', 'home-text', `Answer this on ${n.place || 'your computer'}.`)); return card; }
    const send = async words => {
      const r = await post(`${to}/answer`, { text: words, ...(n.text && { asked: n.text }) }, key, n.on);
      if (r && !r.error) { forget(key); clearNeed(gone(n)); }
    };
    const acts = el('div', 'need-acts'), later = button('home-hide', 'Not now', async () => { const r = await post(`${to}/dismiss`, {}, key, n.on); if (r && !r.error) clearNeed(gone(n)); });
    for (const o of n.options || []) { const b = button(`btn${o === n.recommend ? ' primary' : ''}`, upperOf(o), () => send(o)); b.disabled = busy.has(key); acts.append(b); }
    const form = sayForm(key, n.who, !!n.options?.length, send);
    if (n.options?.length) { acts.append(later); card.append(acts, form); } else { form.append(later); card.append(form); }
    return card;
  }
  function sayForm(key, who, more, send) {
    const form = el('form', 'say'), input = el('input'), go1 = el('button', 'btn', 'Send');
    input.placeholder = more ? 'Or write an answer' : 'Write an answer';
    input.dataset.keep = key;
    input.maxLength = 3000;
    input.setAttribute('aria-label', `Answer ${who}`);
    go1.type = 'submit';
    go1.disabled = busy.has(key);
    form.append(input, go1);
    form.addEventListener('submit', e => { e.preventDefault(); if (input.value.trim()) send(input.value.trim()); });
    return form;
  }

  const upperOf = s => (s ? s[0].toUpperCase() + s.slice(1) : '');
  // One agent: what it last told the person, in its words, then how it's doing.
  function threadRow(x, now) {
    const li = el('li', 'home-row'), h = x.helpers, on = h.working + h.waiting + h.stuck;
    const text = [STATE[x.state], on && `with ${plural(on, 'helper')}`, h.stuck && x.state !== 'stuck' && `${h.stuck} stuck`].filter(Boolean).join(', ');
    const id = `${x.on || ''}${x.to}`;
    li.append(...agentLines(x, `t-${id}`, now));
    const how = el('span', 'home-how');
    how.append(el('span', `dot ${HOME_DOT[x.state]}`), text);
    if (h.total) li.append(...folding(`h-${id}`, how, h.list.map(y => ({ ...y, on: x.on })), now));
    else { const p = el('p', 'home-fold still'); p.append(how); li.append(p); }
    return li;
  }
  function agentLines(x, key, now, small = '') {
    const top = el('div', 'home-top');
    const name = button(`home-name${small}`, x.name, () => openThread(x, x.to));
    name.dataset.k = key;
    top.append(name, when(x, now));
    if (!x.text) return [top];
    return [top, el('p', 'home-text', `${x.now ? 'Now: ' : ''}${upperOf(x.text)}`)];
  }
  // A line that opens into the agents behind it.
  function folding(key, what, list, now) {
    const open = unfolded.has(key);
    const b = button('home-fold', '', () => { if (!unfolded.delete(key)) unfolded.add(key); home(); });
    b.append(what, icon('chevron-down', 'chev'));
    b.setAttribute('aria-expanded', String(open));
    b.dataset.k = key;
    if (!open) return [b];
    const ul = el('ul', 'home-helpers');
    for (const h of list) {
      const li = el('li'), p = el('p', 'home-how');
      p.append(el('span', `dot ${HOME_DOT[h.state]}`), STATE[h.state]);
      li.append(...agentLines(h, `${key}-${h.on || ''}${h.to}`, now, ' small'), p);
      ul.append(li);
    }
    return [b, ul];
  }

  // ---- Now ---------------------------------------------------------------

  function now() {
    const t = data.now;
    const pick = chosen ? data.agents.filter(a => a.who === chosen) : data.agents;
    const jobs = pick.flatMap(a => a.jobs);
    const running = jobs.filter(j => j.state !== 'waiting').length, waiting = jobs.length - running;
    const alerts = (data.alerts || []).filter(a => !chosen || a.who == null || a.who === chosen);
    const open = alerts.filter(a => !a.resolvedAt);
    // An alert about a job says more than its Needs card would, so the card goes.
    const alerted = new Set(open.map(a => a.job).filter(x => x != null));
    const needs = needsOf(data.jobs, t).filter(n => !gotIt.has(n.id) && (!chosen || n.who === chosen) && !(n.job && alerted.has(n.job.id)));
    const asks = side.questions ? side.questions.open : data.questions;
    // The Mac app's headline: does anything need the person. An agent picked: its name. A failed
    // run is its agent's to fix and most notes are for information, so neither counts (2026-12-25:
    // "over 100 things need you", 95 of them test runs their agents were already on).
    const n = needs.length + open.filter(a => a.level === 'urgent').length + (chosen ? 0 : asks);
    // Home says it for a dibs that has one (/api/brief), and here the title is the view's name.
    $('title').textContent = chosen || (!homeless ? TITLES.now : n ? `${n} thing${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you` : 'Nothing needs you');
    // Red when something waits on the person, as the Mac app's headline.
    $('title').classList.toggle('hot', homeless && !chosen && n > 0);
    summary(jobs, running, waiting);
    firstRun();
    capRow();
    recapSection(side.recap);
    // A dibs from before there was one list (0.0.207) has two, in its own words.
    if (data.trouble) { $('needs-sec').hidden = true; troubleSection(t); } else { alertsSection(alerts, t); needsSection(needs, t); }
    schedule(pick, t);
    work(t);
    reviews(t);
    fileLocks(pick, t);
    spendSection(side.spend);
    todayChart($('today'));
  }

  // A job is a file lock when everything it holds is a file lease.
  const isLock = j => j.res.length && j.res.every(r => r.startsWith('files:'));

  // The machine in the rail's foot: how much room is left, red when it's short.
  // Short means what dibs itself holds jobs for: under 15% memory free, under the
  // 5 GB disk floor, load past the core count.
  function meters(m) {
    $('mach-name').textContent = data.computer || data.name || 'This Mac';
    const row = (label, value, frac, bad) => {
      const r = el('div', 'meter');
      const top = el('div', 'meter-top');
      top.append(el('span', null, label), el('span', `meter-val${bad ? ' bad' : ''}`, value));
      const track = el('div', 'meter-track');
      const fill = el('i', bad ? 'bad' : '');
      fill.style.width = `${Math.max(2, Math.min(100, frac * 100))}%`;
      track.append(fill);
      r.append(top, track);
      return r;
    };
    const used = m.memFree != null ? 1 - m.memFree / 100 : 0;
    const out = [row('Memory', m.memFree != null ? `${m.memFree}% free` : '?', used, m.memFree != null && m.memFree < 15)];
    if (m.diskFree != null) out.push(row('Disk', `${gb(m.diskFree)} free`, Math.min(1, 5 * 1024 ** 3 / Math.max(1, m.diskFree)), m.diskFree < 5 * 1024 ** 3));
    if (m.load != null && m.cores) out.push(row('Processor', m.load > m.cores ? 'overloaded' : m.load > 0.7 * m.cores ? 'busy' : 'has room', m.load / m.cores, m.load > m.cores));
    $('meters').replaceChildren(...out);
  }

  // One plain sentence: what runs, what waits, and when that changes. No names: an agent's is often a sentence itself.
  function summary(jobs, running, waiting) {
    const first = !running && !waiting ? 'No jobs right now.' : `${plural(running, 'job')} running${waiting ? `, ${waiting} waiting` : ''}.`;
    const at = (list, k) => Math.min(...list.map(j => j[k]).filter(Boolean));
    const next = at(jobs.filter(j => j.state === 'waiting'), 'startsAt'), done = at(jobs, 'endsAt');
    $('summary').textContent = `${first}${waiting ? (next < Infinity ? ` The next one starts around ${clock(next)}.` : '') : running > 1 && done < Infinity ? ` The first finishes around ${clock(done)}.` : running && done < Infinity ? ` It finishes around ${clock(done)}.` : ''}`;
  }

  // No agent has used dibs yet: whether the hook that brings them is set up, and the button
  // that sets it up. Only on the Mac's own page: the hook is local only.
  function firstRun() {
    const box = $('first'), s = side.settings;
    box.hidden = data.agents.length > 0 || remote() || !s?.hook;
    if (box.hidden) return;
    const on = s.hook.installed;
    box.replaceChildren(el('p', 'prose', on ? 'No agents yet. The Claude Code hook is set up, so new Claude Code sessions will show up here.'
      : 'No agents yet. Set up the Claude Code hook so new Claude Code sessions use dibs.'));
    if (!on) {
      const b = button('btn primary', 'Set up hook', () => post('/api/hook', {}, 'hook'));
      b.disabled = busy.has('hook');
      box.append(b);
    }
  }

  // An agent picked: its slowdown, which the person sets with dibs cap.
  function capRow() {
    const box = $('cap');
    box.hidden = !chosen;
    if (!chosen) return;
    const key = `cap-${chosen}`;
    box.replaceChildren(el('span', 'cap-label', `Hold ${chosen} back:`));
    const seg = el('div', 'seg');
    const cur = (data.caps || []).find(c => c.who === chosen)?.prio || 'off';
    for (const [p, label] of [['off', 'Runs normally'], ['low', 'Behind others'], ['idle', 'Only when idle']]) {
      const b = button('seg-btn', label, () => post('/api/cap', { agent: chosen, prio: p }, key));
      b.setAttribute('aria-pressed', String(p === cur));
      b.disabled = busy.has(key) || !canAct();
      seg.append(b);
    }
    box.append(seg, el('span', 'cap-note', canAct() ? 'Caps every job it runs from now on. dibs cap, logged as you.' : LOOK_ONLY));
  }

  // The jobs: one row per job or task with an end, each with a bar on an axis
  // that spans only the time something is in, so a quiet afternoon isn't empty track.
  function schedule(pick, now) {
    const box = $('timeline');
    const items = [];
    for (const a of pick) {
      for (const j of a.jobs) {
        if (isLock(j)) continue;
        const what = j.purpose || j.cmd || j.res.join(', ');
        if (j.state === 'waiting') {
          const from = j.startsAt || now;
          items.push({ job: j, who: a.who, kind: 'wait', what, res: j.res, from, to: from + (j.est || 10 * 6e4),
            when: j.startsAt ? `starts ~${clock(j.startsAt)}` : `waiting, #${j.place} in line`, tip: j.blocked || j.headline || '' });
        } else {
          items.push({ job: j, who: a.who, kind: j.state === 'paused' ? 'paused' : 'run', what, res: j.res, from: j.started || now, to: j.endsAt || now, open: !j.endsAt,
            when: j.state === 'paused' ? 'paused' : `${doneOf(j)}${j.endsAt ? `ends ~${clock(j.endsAt)}` : `running ${inFor(now - (j.started || now))}`}`, tip: j.paused || j.ends || '' });
        }
      }
      for (const k of a.tasks) {
        if (k.state !== 'doing' || !k.eta) continue;
        items.push({ who: a.who, kind: k.eta < now ? 'late' : 'task', what: k.task || `work in ${k.project || 'a folder'}`, res: ['task'], from: k.started, to: k.eta,
          when: k.eta < now ? `was due ${clock(k.eta)}` : `done by ${clock(k.eta)}`, tip: k.text });
      }
    }
    if (!items.length) {
      $('tl-note').textContent = '';
      box.replaceChildren(el('p', 'empty pad', chosen ? `${chosen} has no jobs and no task with an end time.` : 'Nothing running or waiting. Jobs show up here as agents run them, and tasks once they post with --eta.'));
      return;
    }
    // The axis: from the earliest start (at most an hour back) to the latest end
    // (at most six hours ahead), never narrower than half an hour around now.
    const lo0 = Math.max(now - 36e5, Math.min(now, ...items.map(x => x.from)));
    const hi0 = Math.min(now + 6 * 36e5, Math.max(now + 15 * 6e4, ...items.map(x => x.to)));
    const pad = Math.max(3 * 6e4, (hi0 - lo0) * 0.04);
    const lo = lo0 - pad, hi = hi0 + pad, width = hi - lo;
    const at = t => ((Math.min(hi, Math.max(lo, t)) - lo) / width) * 100;
    const step = [5, 10, 15, 30, 60, 120].map(m => m * 6e4).find(st => width / st <= 5) || 18e4 * 40;
    const ticks = [];
    for (let t = Math.ceil(lo / step) * step; t < hi; t += step) if (Math.abs(at(t) - at(now)) > 12) ticks.push(t);

    const head = el('div', 'srow s-head');
    const axis = el('div', 's-track');
    for (const t of ticks) { const k = el('span', 's-tick', clock(t)); k.style.left = `${at(t)}%`; axis.append(k); }
    const nowTag = el('span', 's-nowtag', 'now');
    nowTag.style.left = `${at(now)}%`;
    axis.append(nowTag);
    head.append(el('span', 's-who', ''), el('span', 's-what', ''), axis, el('span', 's-when', ''));

    items.sort((x, y) => x.who.localeCompare(y.who) || x.from - y.from);
    const rows = items.map((x, i) => {
      const r = el(x.job ? 'button' : 'div', `srow k-${x.kind}${x.job ? ' act' : ''}`);
      r.title = x.job ? `${x.tip ? `${x.tip}. ` : ''}Click for boost, pause or stop` : x.tip;
      if (x.job) { r.type = 'button'; r.addEventListener('click', () => jobSheet(x.job.id)); }
      const what = el('span', 's-what');
      what.append(el('span', `s-dot k-${x.kind}`), el('span', 's-text', x.what), el('span', 's-res', `#${x.job ? x.job.id : ''} ${x.res.join(', ')}`.replace(/^# /, '')));
      const track = el('span', 's-track');
      for (const t of ticks) { const g = el('i', 's-grid'); g.style.left = `${at(t)}%`; track.append(g); }
      const bar = el('i', `s-bar k-${x.kind}${x.open ? ' open' : ''}`);
      bar.style.left = `${at(x.from)}%`;
      bar.style.width = `${Math.max(0.8, at(x.open ? now : x.to) - at(x.from))}%`;
      const nowLine = el('i', 's-now');
      nowLine.style.left = `${at(now)}%`;
      track.append(bar, nowLine);
      r.append(el('span', 's-who', i && items[i - 1].who === x.who ? '' : x.who), what, track, el('span', 's-when', x.when));
      return r;
    });
    $('tl-note').textContent = `${clock(lo)} to ${clock(hi)}. ${press()} a job to change it.`;
    box.replaceChildren(head, ...rows);
  }

  // File leases from dibs hold 'files:...': who holds which files, and who waits for them.
  function fileLocks(pick, now) {
    const locks = pick.flatMap(a => a.jobs.filter(isLock).map(j => ({ ...j, who: a.who })));
    $('files-sec').hidden = !locks.length;
    if (!locks.length) return;
    const held = locks.filter(j => j.state !== 'waiting');
    $('files-note').textContent = `${plural(held.length, 'lease')} held${locks.length > held.length ? `, ${locks.length - held.length} waiting` : ''}`;
    $('files').replaceChildren(...locks.map(j => {
      const r = el('button', 'lrow');
      r.type = 'button';
      r.addEventListener('click', () => jobSheet(j.id));
      const files = j.res.map(x => x.slice(6));
      const name = el('span', 'l-main');
      name.append(el('b', null, j.who), ` ${j.state === 'waiting' ? 'waits for' : 'holds'} `, el('span', 'mono', files.length === 1 ? files[0] : `${files[0]} and ${files.length - 1} more`));
      r.title = files.join('\n');
      r.append(name, el('span', 'l-side', j.state === 'waiting' ? `#${j.place} in line` : `for ${inFor(now - (j.started || now))}`));
      return r;
    }));
  }

  // Every post, newest first, as one stream.
  let shown2 = FEED_STEP;
  function feed(box, posts, now) {
    const items = posts.slice(0, shown2).map((p, i, arr) => {
      const li = el('li', `post${i && arr[i - 1].who === p.who && arr[i - 1].at - p.at < 30 * 6e4 ? ' same' : ''}`);
      const time = el('time', 'post-time', clock(p.at));
      time.dateTime = new Date(p.at).toISOString();
      time.title = ago(now - p.at);
      const who = el('div', 'post-who', p.who);
      if (p.task) who.append(el('span', 'tag', p.task));
      if (p.state !== 'doing') who.append(el('span', `tag ${p.state}`, p.state));
      const body = el('div');
      body.append(who, el('p', 'post-text', p.text));
      li.append(time, body);
      return li;
    });
    if (posts.length > shown2) {
      const li = el('li');
      li.append(button('more', `Show ${Math.min(FEED_STEP, posts.length - shown2)} more`, () => { shown2 += FEED_STEP; feed(box, posts, now); }));
      items.push(li);
    }
    box.replaceChildren(...items);
  }

  // ---- Needs you: the Mac app's Needs (app/Dibs/Models/Needs.swift), from the board ----

  // The app's thresholds. A deploy held two minutes is worth a look; an urgent or high
  // job ten; anything else half an hour. A running job idle 20 minutes while others
  // wait looks stuck (STUCK_AFTER in src/plain.mjs).
  const SHIP_AFTER = 2 * 6e4, IMPORTANT_AFTER = 10 * 6e4, ANY_AFTER = 30 * 6e4, IDLE_AFTER = 20 * 6e4;
  // Cleared here with Got it or Leave it: the job keeps its turn, the card goes. Kept for
  // this tab's life (sessionStorage), so a reload doesn't bring every card back.
  const GOT_IT = `dibs-got-it${new URLSearchParams(location.search).get('m') || ''}`;
  const gotIt = new Set((() => { try { const x = JSON.parse(sessionStorage.getItem(GOT_IT)); return Array.isArray(x) ? x : []; } catch { return []; } })());
  function clearNeed(id) {
    gotIt.add(id);
    // The newest few hundred: ids of jobs long gone stop mattering.
    try { sessionStorage.setItem(GOT_IT, JSON.stringify([...gotIt].slice(-200))); } catch {}
    renderView();
  }
  const RES_NAME = { sim: 'Simulator', 'sim-own': 'Private simulators', 'xcode-build': 'Xcode builds', playwright: 'Browser tests', test: 'Test runs', deploy: 'Deploys', heavy: 'Heavy jobs', files: 'File locks' };
  function resName(r) {
    if (RES_NAME[r]) return RES_NAME[r];
    if (r.startsWith('files:')) return `Files: ${r.slice(6)}`;
    if (r === 'quota:asc') return 'App Store Connect budget';
    return r.startsWith('quota:') ? `${r.slice(6)} budget` : r;
  }
  const inSentence = r => (r === 'sim' ? 'the simulator' : ['sim-own', 'playwright', 'test', 'deploy', 'heavy'].includes(r) ? resName(r).toLowerCase() : resName(r));
  const WHY = {
    sim: 'Only one agent can use the iPhone simulator at a time',
    'sim-own': 'This Mac only has memory for a few private simulators at once',
    'xcode-build': 'This Mac only runs a couple of app builds at once, because each one uses a lot of memory',
    playwright: 'This Mac only runs a couple of browser tests at once, because each one opens its own browser',
    test: "This Mac only runs a few test runs at once, so it doesn't slow to a crawl",
    deploy: "Only one deploy per project runs at a time, so two releases of it don't clash",
    heavy: 'Only one heavy job runs at a time, so the Mac stays usable',
  };
  const whyRes = r => WHY[r] || (r.startsWith('quota:') ? `Agents share a limited number of calls to ${resName(r).replace(' budget', '')}` : `Only so many agents can use ${inSentence(r)} at once`);
  // "about 4 min", as the CLI and the app say it.
  function about(ms) {
    const m = Math.round(ms / 6e4);
    if (ms < 6e4) return 'under a minute';
    if (m < 60) return `about ${m} min`;
    return m % 60 ? `about ${Math.floor(m / 60)} hr ${m % 60} min` : `about ${m / 60} hr`;
  }
  const mins = ms => about(ms).replace('about ', '');
  const upper = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
  function fileName(r) {
    if (!r.startsWith('files:')) return null;
    const parts = r.slice(6).split('/').filter(Boolean), last = parts.at(-1);
    if (!last) return r.slice(6);
    if (!last.includes('*')) return last;
    const folder = parts.slice(0, -1).reverse().find(x => !x.includes('*'));
    return folder ? `${folder}/${last}` : 'Every file';
  }
  const isShip = j => j.res.some(r => r === 'deploy' || r.startsWith('deploy-') || r.startsWith('deploy:'))
    || (j.res.includes('quota:asc') && `${j.purpose || ''} ${j.cmd || ''}`.toLowerCase().includes('testflight'));
  const isDisk = j => j.family === 'disk' || (j.waitingFor || '').includes('disk space');
  // Waiting on the Mac or a budget, not behind someone: going first can't help.
  const waitsOnMac = j => !!j.family && j.family !== 'line' && j.family !== 'idle';

  // A queue per resource: who has it, and who waits, by place. Every file lease is one queue.
  function queuesOf(jobs) {
    const qs = new Map();
    for (const j of jobs) for (const r of j.res) {
      const k = r.startsWith('files:') ? 'files' : r;
      if (!qs.has(k)) qs.set(k, { res: k, serving: [], waiting: [] });
      const q = qs.get(k);
      const list = j.state === 'waiting' ? q.waiting : q.serving;
      if (!list.includes(j)) list.push(j);
    }
    for (const q of qs.values()) q.waiting.sort((a, b) => a.place - b.place);
    return [...qs.values()].sort((a, b) => b.waiting.length - a.waiting.length || resName(a.res).localeCompare(resName(b.res)));
  }

  function needsOf(jobs, now) {
    const out = [], seen = new Set(), full = [];
    const qs = queuesOf(jobs);
    // A job holding the line that looks stuck comes first: the person can do most about it.
    for (const q of qs) {
      if (!q.waiting.length) continue;
      for (const j of q.serving) {
        if (j.state !== 'running' || j.kind === 'hold' || (j.idleMs || 0) < IDLE_AFTER || seen.has(j.id)) continue;
        seen.add(j.id);
        const n = q.waiting.length;
        out.push({ kind: 'idle', id: `idle-${j.id}`, job: j, line: q.res, who: j.who, since: now - j.idleMs, title: `${j.who}'s job looks stuck`,
          detail: `${j.purpose ? `Its job (${j.purpose})` : 'Its job'} hasn't done anything for ${mins(j.idleMs)}, and ${n === 1 ? `${q.waiting[0].who} is` : `${n} others are`} waiting for ${inSentence(q.res)}. `
            + `If ${j.who} has stopped working on it, stop it so the next one can start. If it's still working, leave it.` });
      }
    }
    for (const q of qs) {
      const long = [];
      for (const j of q.waiting) {
        if (seen.has(j.id)) continue;
        seen.add(j.id);
        const waited = now - (j.queued || now);
        const why = j.waitingFor ? `Waiting for ${j.waitingFor.replace(/\.$/, '')}.` : '';
        if (isDisk(j)) full.push(j);
        else if (isShip(j) && waited >= SHIP_AFTER) out.push({ kind: 'ship', id: `ship-${j.id}`, job: j, line: q.res, who: j.who, since: j.queued, title: `${j.who} can't ship yet`, detail: [j.purpose && `${upper(j.purpose)}.`, why].filter(Boolean).join(' ') });
        else if ((j.prio === 'urgent' || j.prio === 'high') && waited >= IMPORTANT_AFTER) out.push(stuckNeed(j, q, waited, now));
        else if (waited >= ANY_AFTER) long.push(j);
      }
      // A long line is one problem, not one per job.
      if (long.length) {
        const first = long.reduce((a, b) => ((a.queued || now) <= (b.queued || now) ? a : b));
        const need = long.length === 1 ? stuckNeed(first, q, now - first.queued, now)
          : { kind: 'stuck', line: q.res, who: null, since: first.queued, title: `${long.length} agents have been waiting over half an hour`,
            detail: `${whyRes(q.res)}, so they're taking turns. ${first.who} has waited longest, ${mins(now - first.queued)}. They all start by themselves. If one of them is more urgent, open the queue and let it go first.` };
        need.id = `long-${q.res}`;
        out.push(need);
      }
    }
    if (full.length) {
      const who = [...new Set(full.map(j => j.who))];
      const names = who.length <= 2 ? who.join(' and ') : `${who.slice(0, -1).join(', ')} and ${who.at(-1)}`;
      const w = full[0].waitingFor || '';
      const space = w.includes('(') ? w.slice(w.indexOf('(') + 1).replace(/\)$/, '') : '';
      out.push({ kind: 'disk', id: 'disk', job: full[0], line: full[0].res[0], who: full[0].who, since: Math.min(...full.map(j => j.queued || now)),
        title: `The disk is too full for ${names} to start`, detail: `${space ? `${upper(space)}. ` : ''}Free up some space and ${who.length === 1 ? 'it starts on its own' : 'they start on their own'}.` });
    }
    return out;
  }

  // One agent waiting too long, said for someone who has never heard of a queue.
  function stuckNeed(j, q, waited, now) {
    const me = j.who, holder = q.serving[0]?.who, left = q.serving[0]?.endsAt ? Math.max(0, q.serving[0].endsAt - now) : null;
    const starts = left == null ? 'It starts by itself as soon as the other one is done.' : left < 6e4 ? 'It starts by itself any moment now.' : `It starts by itself in about ${mins(left)}, when the other one is done.`;
    const base = { kind: 'stuck', id: `stuck-${j.id}`, job: j, line: q.res, who: me, since: j.queued };
    const file = q.res === 'files' ? fileName(j.res.find(r => r.startsWith('files:')) || '') : null;
    if (waitsOnMac(j) && j.waitingFor) return { ...base, title: `${me} has been waiting ${mins(waited)} to start`, detail: `It's waiting for ${j.waitingFor.replace(/\.$/, '')}. It starts by itself. Letting it go first won't help, since it isn't waiting behind another agent.` };
    if (file) return { ...base, title: 'Two agents need the same file', detail: `${me} wants to change ${file}, but ${holder || 'another agent'} is changing it right now. ${me} waits so neither one overwrites the other's work. ${starts} You don't need to do anything.` };
    if (holder) return { ...base, title: `${me} has been waiting ${mins(waited)} for its turn`, detail: `${whyRes(q.res)}, and ${holder} is using it now. ${starts} If ${me}'s work is more urgent, you can let it go first.` };
    return { ...base, title: `${me} has been waiting ${mins(waited)} to start`, detail: "This Mac is too busy for more work right now, so new work waits until it calms down. It starts by itself. You don't need to do anything unless it's urgent." };
  }

  let stopArmed = null;
  // ---- Alerts: what's wrong and its one fix (src/alerts.mjs), the same list as dibs alerts ----

  // Red for what holds a person up or breaks dibs, yellow for what's slow, grey for a
  // job that failed; green once it's resolved.
  const ALERT_DOT = { urgent: 'running', warn: 'waiting', note: 'idle' };
  const alertsShown = new Set();
  function alertsSection(alerts, now) {
    $('alerts-sec').hidden = !alerts.length;
    if (!alerts.length) return;
    const open = alerts.filter(a => !a.resolvedAt);
    // Failed runs go under one line, since their agents are the ones to fix them, and so does what's settled.
    const theirs = open.filter(a => a.level !== 'urgent' && a.who), rest = open.filter(a => !theirs.includes(a)), over = alerts.filter(a => a.resolvedAt);
    $('alerts-note').textContent = rest.length ? `${rest.length} open` : '';
    const cards = list => list.map(a => {
      const card = el('article', `need card${a.resolvedAt ? ' done' : ''}`);
      const head = el('div', 'need-head');
      const title = el('h3', 'need-title');
      title.append(el('span', `dot ${a.resolvedAt ? 'busy' : ALERT_DOT[a.level] || 'idle'}`), ' ', el('b', null, a.title));
      head.append(title, el('span', 'need-ago', a.resolvedAt ? `resolved ${clockOf(a.resolvedAt)}` : now - a.since < 6e4 ? 'just now' : `since ${clockOf(a.since)}`));
      card.append(head);
      if (a.resolvedAt) return card;
      const more = [a.why && `Why: ${upper(a.why.replace(/\.$/, ''))}.`, a.detail].filter(Boolean).join(' ');
      if (more) card.append(el('p', 'need-text', more));
      const fix = el('p', 'need-text');
      fix.append(el('b', null, 'Fix: '), a.fix);
      card.append(fix);
      const acts = el('div', 'need-acts');
      const b = button('btn', 'Dismiss', () => post('/api/alerts/dismiss', { id: a.id }, `alert-${a.id}`));
      b.title = 'Clears it for a day. If the cause is still there after that, it comes back.';
      b.disabled = busy.has(`alert-${a.id}`);
      if (!remote()) acts.append(b);
      if (a.job != null) acts.append(button('link', 'See the queue', () => go('queues', '')));
      card.append(acts);
      return card;
    });
    const fold = (key, list, what) => {
      if (!list.length) return [];
      const shown = alertsShown.has(key);
      const b = button('home-fold', what, () => { if (!alertsShown.delete(key)) alertsShown.add(key); renderView(); });
      b.append(icon('chevron-down', 'chev'));
      b.setAttribute('aria-expanded', String(shown));
      return [b, ...(shown ? cards(list) : [])];
    };
    $('alerts').replaceChildren(...cards(rest), ...fold('theirs', theirs, `${plural(theirs.length, 'failed job')} for agents to fix`), ...fold('over', over, `${over.length} settled`));
  }
  // What's wrong here, in the person's words, one entry per cause (src/trouble.mjs). An agent picked: its own, and the computer's.
  function troubleSection(now) {
    const mine = data.trouble.map(x => (chosen && x.jobs ? { ...x, jobs: x.jobs.filter(j => j.who === chosen) } : x))
      .filter(x => !chosen || (x.jobs && x.is !== 'disk' && x.is !== 'memory' ? x.jobs.length : !x.who || x.who === chosen));
    $('alerts-sec').hidden = !mine.length;
    if (!mine.length) return;
    $('t-alerts').textContent = 'Problems';
    $('alerts-note').textContent = '';
    const jobs = (x, what) => {
      const open = alertsShown.has(x.id);
      const b = button('home-fold', what, () => { if (!alertsShown.delete(x.id)) alertsShown.add(x.id); renderView(); });
      b.append(icon('chevron-down', 'chev'));
      b.setAttribute('aria-expanded', String(open));
      const list = el('ul', 'trouble-jobs');
      if (open) list.append(...x.jobs.slice(0, 8).map(j => {
        const row = el('li');
        if (x.is === 'failed') row.append(el('b', null, j.who), el('span', null, `${j.n > 1 ? `${j.n} failed, the last ` : ''}${j.n > 1 ? ago(now - j.at) : upper(ago(now - j.at))}: ${j.what}`));
        else row.append(el('b', null, upper(j.what)), el('span', null, `${j.who}, ${mins(now - j.at)}`));
        return row;
      }), ...(x.jobs.length > 8 ? [el('li', 'more', `And ${x.jobs.length - 8} more.`)] : []));
      return open ? [b, list] : [b];
    };
    $('alerts').replaceChildren(...mine.flatMap(x => {
      const n = x.jobs?.length;
      if (x.is === 'failed') return jobs(x, `${plural(n, 'agent')} ${n === 1 ? 'has' : 'have'} failed jobs to fix`);
      const card = el('article', 'need card'), head = el('div', 'need-head'), title = el('h3', 'need-title');
      title.append(el('span', `dot ${ALERT_DOT[x.level] || 'idle'}`), ' ', el('b', null, x.title));
      head.append(title);
      if (x.is !== 'wait') head.append(el('span', 'need-ago', ago(now - x.since)));
      card.append(head, el('p', 'need-text', x.line));
      if (n) card.append(...jobs(x, x.is === 'wait' ? (n === 1 ? 'Which job' : 'Which jobs') : `${plural(n, 'job')} waiting for it`));
      const acts = el('div', 'need-acts'), key = `alert-${x.id}`;
      if ((x.is === 'idle' || x.is === 'slow') && x.job != null && canAct()) {
        const armed = stopArmed === x.id;
        acts.append(button(`btn ${armed ? 'primary' : 'danger'}`, armed ? 'Yes, stop it' : 'Stop it…', () => {
          if (!armed) { stopArmed = x.id; return renderView(); }
          stopArmed = null;
          post(`/api/jobs/${x.job}/stop`, { expect: 'running' }, key);
        }));
      }
      if (!remote()) acts.append(button('btn', 'Hide for a day', () => post('/api/alerts/dismiss', { id: x.ids[0], ids: x.ids }, key)));
      for (const b of acts.children) b.disabled = busy.has(key);
      if (acts.childElementCount) card.append(acts);
      return [card];
    }));
  }
  // What happened while the person was away, from the Mac's recap (src/recap.mjs): what's stuck
  // and what missed its deadline first, then what finished, then what was decided without them.
  // Each row opens where it happened; Got it puts the card away until the next time away.
  function recapSection(r) {
    const mine = x => !chosen || x.who === chosen;
    const rows = r ? [
      ...r.stuck.filter(mine).map(x => ({ dot: 'blocked', head: `${x.who} is stuck`, text: `${x.task}: ${x.text}`, at: x.at, open: () => go('progress', x.who) })),
      ...(r.stopped || []).filter(mine).map(x => ({ dot: 'blocked', head: `${x.who} stopped mid-task`, text: `${x.task}: ${x.state === 'taken' ? `${x.taker} took it` : x.state === 'open' ? (x.to ? `given to ${x.to}` : x.offered ? `offered to ${x.offered}` : 'nobody has it yet') : x.state === 'done' ? 'finished' : 'dropped'}.`, at: x.at, open: () => go('now', '') })),
      ...r.failed.filter(mine).map(x => ({ dot: 'running', head: `${x.who} missed a deadline`, text: `${x.what} failed (exit ${x.code}).`, at: x.at, open: () => go('history', '') })),
      ...r.done.filter(mine).map(x => ({ dot: 'busy', head: `${x.who} finished ${x.task}`, text: [x.text, x.proof && `Done, ${x.proof.line}.`].filter(Boolean).join(' '), at: x.at, open: () => go('progress', x.who) })),
      // What dibs saw an agent ship (src/trail.mjs): its record, so it says so.
      ...(r.shipped || []).filter(mine).map(x => ({ dot: 'busy', head: `${x.who} shipped`, text: `${x.text}${x.repo ? ` in ${x.repo}` : ''}. Seen by dibs.`, at: x.at, open: () => go('progress', x.who) })),
      ...r.decided.filter(mine).map(x => ({ dot: 'idle', head: x.rule ? `Your rule ${x.rule} answered ${x.who}` : `${x.who} decided without you`, text: `${x.text} ${x.answer}.`, at: x.at, open: () => go(x.rule ? 'settings' : 'questions', '') })),
      ...(r.spent && !chosen ? [{ dot: r.spent.near.length ? 'blocked' : 'idle', head: `Agents spent ${dollars(r.spent.total)}`, at: r.until,
        text: [r.spent.byProject.slice(0, 3).map(x => `${x.name || 'no project'} ${dollars(x.amount)}`).join(', '),
          ...r.spent.near.map(c => `${capOf(c)} is at ${Math.round(c.pct * 100)}% of its ${dollars(c.limit)} cap`)].join('. '), open: () => $('spend-sec').scrollIntoView({ block: 'start' }) }] : []),
      ...(r.reviewed || []).filter(x => mine(x) || (chosen && x.author === chosen)).map(x => ({ dot: x.verdict === 'approved' ? 'busy' : 'blocked',
        head: `${x.who} ${x.verdict === 'approved' ? 'approved' : 'asked for changes to'} ${x.author}'s ${x.what}`, text: x.note || `In ${x.project}.`, at: x.at, open: () => go('now', '') })),
    ] : [];
    const notes = r ? r.notes.filter(mine).reduce((k, x) => k + x.n, 0) : 0;
    const tail = r && !chosen ? [r.ran && `${r.ran} run${r.ran === 1 ? '' : 's'} finished fine`, r.failing && `${r.failing} failed and ${r.failing === 1 ? "hasn't" : "haven't"} passed since`].filter(Boolean) : [];
    $('recap-sec').hidden = !rows.length && !notes && !tail.length;
    if ($('recap-sec').hidden) return;
    $('recap-note').textContent = `Since ${clockOf(r.since)}`;
    const SHOW = 6;
    const cards = rows.slice(0, SHOW).map(x => {
      const card = el('article', 'need card recap-row');
      const head = el('div', 'need-head');
      const title = el('h3', 'need-title');
      title.append(el('span', `dot ${x.dot}`), ' ', el('b', null, x.head));
      head.append(title, el('span', 'need-ago', clockOf(x.at)));
      card.append(head, el('p', 'need-text', x.text));
      card.tabIndex = 0;
      card.addEventListener('click', x.open);
      card.addEventListener('keydown', e => { if (e.key === 'Enter') x.open(); });
      return card;
    });
    const foot = el('div', 'need-acts recap-foot');
    const line = [...tail, rows.length > SHOW && `${rows.length - SHOW} more in Progress`].filter(Boolean).join('. ');
    if (line) foot.append(el('span', 'sec-note', `${line}.`));
    if (notes) foot.append(button('link', `${notes} note${notes === 1 ? '' : 's'} for you`, () => go('messages', '')));
    foot.append(button('btn', 'Got it', () => { away = null; render(); }));
    $('recap').replaceChildren(...cards, foot);
  }
  // Money agents spent and recorded (dibs spend): caps first, with how full they are, then this
  // month by project and by agent. Hidden until something is recorded or a cap is set.
  const dollars = c => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const capOf = c => (c.on && c.project ? `${c.on} for ${c.project}` : c.on || (c.project ? `Everything for ${c.project}` : 'All spend'));
  function spendSection(sp) {
    const m = sp?.month;
    $('spend-sec').hidden = !sp || (!m.total && !m.held && !sp.caps.length);
    if ($('spend-sec').hidden) return;
    $('spend-note').textContent = `${dollars(m.total)} this month, ${dollars(sp.today.total)} today${m.held ? `, ${dollars(m.held)} held` : ''}`;
    const rows = sp.caps.map(c => {
      const r = el('div', 'lrow gauge');
      const bad = c.pct >= 0.8;
      const track = el('div', 'meter-track wide');
      const fill = el('i', bad ? 'bad' : '');
      fill.style.width = `${Math.max(2, Math.min(100, c.pct * 100))}%`;
      track.append(fill);
      const name = el('span', 'l-main');
      name.append(el('b', null, capOf(c)), ` ${c.per === 'day' ? 'today' : 'this month'}`);
      r.title = `Cap set by ${c.by}`;
      r.append(name, track, el('span', `l-side${bad ? ' bad' : ''}`, `${dollars(c.used)} of ${dollars(c.limit)}`));
      return r;
    });
    const by = (label, list, none) => {
      if (!list.length) return;
      const r = el('div', 'lrow');
      const main = el('span', 'l-main');
      main.append(el('b', null, label), ` ${list.slice(0, 6).map(x => `${x.name || none} ${dollars(x.amount)}`).join(', ')}${list.length > 6 ? `, and ${list.length - 6} more` : ''}`);
      r.append(main);
      rows.push(r);
    };
    by('By project', m.byProject, 'no project');
    by('By agent', m.byAgent, 'unknown');
    $('spend').replaceChildren(...rows);
  }
  // Work items (dibs work, and handoffs, which are items too): what's blocked and why first, then
  // who has what, what nobody has claimed, and what closed lately with its proof, so a done
  // dibs checked reads apart from one it only has the agent's word for.
  const WORK_ORDER = { blocked: 0, claimed: 1, open: 2, done: 3, dropped: 4 };
  function work(now) {
    // Work a session left unfinished (src/carry.mjs) leads, with what dibs knows and the person's moves.
    const carries = (data.handoffs || []).filter(x => x.carry && (!chosen || [x.carry.who, x.to, x.taker].includes(chosen)));
    const list = (data.work || []).filter(x => !carries.some(c => c.id === x.id) && (!chosen || [x.from, x.to, x.owner].includes(chosen)))
      .sort((a, b) => WORK_ORDER[a.state] - WORK_ORDER[b.state] || (b.closedAt || 0) - (a.closedAt || 0) || a.createdAt - b.createdAt);
    $('work-sec').hidden = !list.length && !carries.length;
    if (!list.length && !carries.length) return;
    const n = st => list.filter(x => x.state === st).length;
    $('work-note').textContent = [n('blocked') && `${n('blocked')} blocked`, n('claimed') && `${n('claimed')} in hand`, n('open') && `${n('open')} not claimed`]
      .filter(Boolean).join(', ') || 'Nothing in flight';
    $('work').replaceChildren(...carries.map(x => carried(x, now)), ...list.map(x => {
      const r = el('div', 'lrow');
      const main = el('span', 'l-main');
      main.append(el('span', 'mono', x.id), ' ', el('b', null, x.title));
      if (x.state === 'blocked') main.append(el('span', 'sec-note hot', ` blocked: ${x.blocked}`));
      const side = x.state === 'claimed' ? `${x.owner}, ${ago(now - x.claimedAt)}`
        : x.state === 'blocked' ? (x.owner || 'nobody has it')
          : x.state === 'open' ? (x.offer ? `offered to ${x.offer.to} ${ago(now - x.offer.at)}` : x.to ? `for ${x.to}, not claimed` : 'not claimed')
            : x.state === 'done' ? `done, ${x.proof && x.proof.proved ? x.proof.line : 'no proof'}` : 'dropped';
      const s = el('span', `l-side${x.state === 'done' && !(x.proof && x.proof.proved) ? ' hot' : ''}`, side);
      r.title = [x.goal && `Done when: ${x.goal}`, x.context, `From ${x.from}`, x.proof && x.proof.line].filter(Boolean).join('\n');
      r.append(main, s);
      return r;
    }));
  }
  // Work an agent left unfinished when its session ended: what dibs knows of it, and the person's
  // two moves, give it to an agent or drop it. Giving sends that agent work, so it needs talk.
  function carried(x, now) {
    const c = x.carry, key = `handoff-${x.id}`;
    const row = el('div', 'row carry');
    const where = x.state === 'taken' ? `${x.taker} took it ${ago(now - x.takenAt)}` : x.to ? `given to ${x.to}, not taken yet`
      : c.offered && !c.returned ? `offered to ${c.offered}, not taken yet` : 'nobody has it';
    row.append(el('b', null, `${c.who} stopped mid-task: ${x.title}`), el('span', 'sec-note', ` ${ago(now - c.stoppedAt)}, ${where}`));
    const facts = [c.branch && `branch ${c.branch}`, c.changed ? `${plural(c.changed, 'file')} not committed` : null,
      c.unpushed ? `${plural(c.unpushed, 'commit')} not pushed` : null].filter(Boolean);
    if (facts.length) row.append(el('p', 'sec-note', facts.join(', ')));
    const more = el('details');
    more.append(el('summary', null, 'What dibs knows'), el('pre', 'carry-text', c.text));
    row.append(more);
    if (x.state !== 'open') return row;
    const acts = el('div', 'need-acts');
    if (canTalk()) {
      const names = [...new Set([...(data.listening || []), ...(data.agents || []).map(a => a.who)])].filter(n => n !== c.who);
      if (names.length) {
        const pick = el('select');
        pick.setAttribute('aria-label', 'Agent to give it to');
        for (const n of names) pick.append(el('option', null, n));
        const give = button('btn primary', 'Give to agent', () => post(`/api/handoffs/${x.id}/give`, { to: pick.value }, key));
        give.disabled = busy.has(key);
        acts.append(pick, give);
      }
    }
    if (canAct()) {
      const drop = button('btn quiet', 'Drop it', () => post(`/api/handoffs/${x.id}/drop`, {}, key));
      drop.disabled = busy.has(key);
      acts.append(drop);
    }
    if (acts.childNodes.length) row.append(acts);
    return row;
  }
  // Changes agents asked each other to review (dibs review): who has each open one, and the day's answers.
  function reviews(now) {
    const list = (data.reviews || []).filter(x => !chosen || [x.from, x.reviewer, x.by].includes(chosen));
    $('reviews-sec').hidden = !list.length;
    if (!list.length) return;
    const open = list.filter(x => x.state === 'open').length;
    $('reviews-note').textContent = open ? `${open} waiting for an answer` : 'All answered';
    $('reviews').replaceChildren(...list.map(x => {
      const row = el('div', 'row');
      const what = x.branch || `${x.base.slice(0, 7)}..${x.head.slice(0, 7)}`;
      const where = x.state === 'open' ? (x.reviewer ? `with ${x.reviewer}, asked ${ago(now - x.at)}` : 'nobody has it yet')
        : x.state === 'approved' ? `approved by ${x.by} ${ago(now - x.answeredAt)}` : `${x.by} asked for changes ${ago(now - x.answeredAt)}`;
      row.append(el('b', null, `${what} in ${x.project}`), el('span', 'sec-note', ` from ${x.from}, ${where}`));
      const said = x.verdict || x.note;
      if (said) row.title = said;
      return row;
    }));
  }
  // The clock today; with the weekday within a week, the date further off, so yesterday's 6:40 PM doesn't read as later today.
  function clockOf(ms) {
    const d = new Date(ms), time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === new Date().toDateString()) return time;
    const day = Math.abs(Date.now() - ms) < 6 * 864e5 ? d.toLocaleDateString([], { weekday: 'short' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `${day} ${time}`;
  }

  function needsSection(needs, now) {
    $('needs-sec').hidden = !needs.length;
    if (!needs.length) return;
    $('needs-note').textContent = '';
    $('needs').replaceChildren(...needs.map(n => {
      const card = el('article', 'need card');
      const head = el('div', 'need-head');
      const title = el('h3', 'need-title');
      // The agent's name in ink, the rest quieter, as the app says it.
      if (n.who && n.title.startsWith(n.who)) title.append(el('b', null, n.who), el('span', null, n.title.slice(n.who.length)));
      else title.append(el('b', null, n.title));
      head.append(title, el('span', 'need-ago', now - n.since < 6e4 ? 'just now' : `${mins(now - n.since)} ago`));
      card.append(head, el('p', 'need-text', n.detail));
      const acts = el('div', 'need-acts');
      const see = () => { qTab = n.line; go('queues', ''); };
      const key = n.job ? `job-${n.job.id}` : n.id;
      const add = b => { b.disabled = busy.has(key); acts.append(b); return b; };
      if (n.kind === 'idle') {
        const armed = stopArmed === n.id;
        if (canAct()) {
          add(button(`btn ${armed ? 'primary' : 'danger'}`, armed ? 'Yes, stop it' : 'Stop it…', () => {
            if (!armed) { stopArmed = n.id; return renderView(); }
            stopArmed = null;
            post(`/api/jobs/${n.job.id}/stop`, { expect: 'running' }, key);
          }));
        }
        add(button('btn', 'Leave it', () => clearNeed(n.id))).title = `Clears this. ${n.who} keeps its turn.`;
        acts.append(button('link', 'See the queue', see));
      } else if (n.job && n.kind !== 'disk') {
        add(button('btn primary', 'Got it', () => clearNeed(n.id))).title = 'Clears this. It starts by itself when its turn comes.';
        if (canAct() && n.job.prio !== 'urgent' && n.line !== 'files' && !waitsOnMac(n.job)) add(button('btn', 'Let it go first', () => post(`/api/jobs/${n.job.id}/boost`, { prio: 'urgent' }, key)));
        acts.append(button('link', 'See the queue', see));
      } else acts.append(button('btn primary', 'See the queue', see));
      card.append(acts);
      return card;
    }));
  }

  // ---- Today: the app's TodayChart --------------------------------------------

  // The past 12 hours: at the busiest point of each hour, how many agents ran and how
  // many waited, side by side. The hour in progress is lighter: it isn't done.
  function todayChart(box) {
    const h = side.today;
    if (!h) return box.childElementCount || box.replaceChildren(loading('Reading the past day'));
    const now = data.now, cut = now - 12 * 36e5;
    const hours = h.hourly.filter(x => x.hour >= cut - 36e5 && x.hour <= now);
    if (!hours.length || hours.every(x => !x.held && !x.waiting)) return box.replaceChildren(el('p', 'empty pad', 'Nothing recorded yet.'));
    const W = widthOf(box) - 36, H = 150, L = 4, R = 28, B = 22, T = 8;
    const max = Math.max(1, ...hours.map(x => Math.max(x.held || 0, x.waiting || 0)));
    const { step, top } = nice(max, 3);
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Agents running and waiting each hour, past 12 hours' });
    const y = v => T + (H - T - B) * (1 - v / top);
    for (let v = 0; v <= top; v += step) {
      s.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }));
      s.append(svg('text', { x: W - R + 6, y: y(v) + 4, class: 'ax' }, String(v)));
    }
    const slot = (W - L - R) / hours.length, bw = Math.max(3, Math.min(18, slot * 0.32));
    const live = new Date(now); live.setMinutes(0, 0, 0);
    hours.forEach((x, i) => {
      const cx = L + i * slot + slot / 2, cur = x.hour >= +live;
      const g = svg('g', cur ? { opacity: 0.45 } : {});
      g.append(svg('title', {}, `${clock(x.hour)}: ${x.held || 0} running, ${x.waiting || 0} waiting${cur ? ' (so far)' : ''}`));
      g.append(svg('rect', { x: cx - bw - 1, width: bw, y: y(x.held || 0), height: Math.max(0, y(0) - y(x.held || 0)), rx: 3, class: 'f-ran' }));
      g.append(svg('rect', { x: cx + 1, width: bw, y: y(x.waiting || 0), height: Math.max(0, y(0) - y(x.waiting || 0)), rx: 3, class: 'f-wait' }));
      s.append(g);
      if (i % 3 === 0) s.append(svg('text', { x: cx, y: H - 5, class: 'ax mid' }, new Date(x.hour).toLocaleTimeString([], { hour: 'numeric' })));
    });
    const legend = el('div', 'legend chart-legend');
    legend.append(el('i', 'key f-ran'), 'Running', el('i', 'key f-wait'), 'Waiting');
    box.replaceChildren(legend, s);
  }

  // ---- Progress: one block per agent, as the app's Progress -------------------

  // The app's AgentTile: a loud hue by a steady hash, and a monogram.
  const HUES = ['#2F5BFF', '#00C266', '#FF3EA5', '#8A4DFF', '#FF8A00', '#00B8F5', '#FFD000', '#C4F235'];
  function djb2(s) { let h = 5381; for (const ch of s) h = ((h << 5) + h + ch.codePointAt(0)) >>> 0; return h; }
  function monogram(name) {
    const parts = name.split(/[-_/ .]/).filter(Boolean), last = parts.at(-1);
    if (parts.length >= 2 && (last.length <= 2 || (last.length <= 3 && /\d/.test(last)))) return last.toUpperCase();
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
  }
  function tile(name, size = 28) {
    const hex = HUES[djb2(name) % HUES.length];
    const n = parseInt(hex.slice(1), 16), lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
    const t = el('span', 'tile', monogram(name));
    t.style.cssText = `--size:${size}px;background:${hex};color:${lum > 150 ? '#111113' : '#fff'}`;
    t.setAttribute('aria-hidden', 'true');
    return t;
  }
  // "12m", "1h 5m": the app's short way.
  const short = ms => { const m = Math.ceil(Math.max(0, ms) / 6e4); return m < 60 ? `${m}m` : m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`; };
  const taskLate = (k, now) => k.state === 'doing' && k.eta && k.eta < now;
  // The state dot (scratchpad ia.md): busy green, late a yellow ring, blocked a red ring, done grey.
  // Expired (no word for hours, src/progress.mjs EXPIRE_AFTER) is grey too: nothing to wait on.
  const taskDot = (k, now) => (k.state === 'done' || k.state === 'expired' ? 'done' : k.state === 'blocked' ? 'blocked' : taskLate(k, now) ? 'late' : 'busy');
  function taskWhen(k, now) {
    if (k.state === 'done') return `done at ${clock(k.last)}`;
    if (k.state === 'expired') return `no word since ${clock(k.last)}, so taken for finished`;
    if (k.state === 'blocked') return `blocked since ${clock(k.last)}`;
    if (!k.eta) return null;
    return k.eta >= now ? `done by ${clock(k.eta)}, in ${short(k.eta - now)}` : `was due ${clock(k.eta)}, ${short(now - k.eta)} late`;
  }
  const opened = new Set();
  function progressView() {
    const box = $('v-progress');
    const now = data.now;
    $('summary').textContent = "What agents say they're working on, in their own words, and what dibs saw them do.";
    const agents = data.agents.filter(a => (a.tasks.length || a.trail?.length) && (!chosen || a.who === chosen));
    const out = [];
    if (!agents.length) out.push(quiet(chosen ? `${chosen} hasn't posted progress in the last day.` : 'No progress posted yet.', 'Agents post here as they work: dibs progress "what just happened" --task name --eta 20m'));
    for (const a of agents) {
      const block = el('section', 'agent-block');
      const head = el('div', 'agent-head');
      const ks = [...a.tasks].sort((x, y) => y.last - x.last);
      const open = ks.filter(k => k.state !== 'done' && k.state !== 'expired').length, late = ks.filter(k => taskLate(k, now)).length;
      const names = el('div');
      names.append(el('h2', null, a.who), el('p', 'agent-sum', [ks.length && (open ? `${open} open` : 'nothing open'), late && `${late} late`, a.lastPost && `last posted ${ago(now - a.lastPost.at)}`, !a.lastPost && 'never posted'].filter(Boolean).join(' · ')));
      head.append(tile(a.who), names);
      const card = el('div', 'card rows');
      for (const k of ks) {
        const row = el('div', 'trow');
        const top = el('div', 'trow-top');
        top.append(el('span', `dot ${taskDot(k, now)}`), el('b', 'trow-name', k.task || `Work in ${k.project || 'a folder'}`));
        const place = [k.task && k.project, k.branch].filter(Boolean).join(' · ');
        if (place) top.append(el('span', 'trow-place', place));
        const when = taskWhen(k, now);
        if (when) top.append(el('span', `trow-when${taskLate(k, now) ? ' late' : ''}`, when));
        row.append(top, el('p', `trow-text${k.state === 'done' || k.state === 'expired' ? ' done' : ''}`, k.text));
        const earlier = (side.posts || []).filter(p => p.who === a.who && (p.task || null) === (k.task || null) && (k.task || p.project === k.project)).sort((x, y) => y.at - x.at).slice(1);
        if (earlier.length) {
          const key = `${a.who}\0${k.task || k.project}`;
          const d = el('details', 'earlier');
          d.open = opened.has(key);
          d.addEventListener('toggle', () => { if (d.open) opened.add(key); else opened.delete(key); });
          d.append(el('summary', null, earlier.length === 1 ? '1 earlier post' : `${earlier.length} earlier posts`));
          for (const p of earlier) { const li = el('div', 'earlier-post'); li.append(el('time', null, clock(p.at)), el('span', null, p.text)); d.append(li); }
          row.append(d);
        }
        card.append(row);
      }
      block.append(head);
      if (ks.length) block.append(card);
      if (a.trail?.length) block.append(trailCard(a.trail));
      out.push(block);
    }
    const posts = (side.posts || []).filter(p => !chosen || p.who === chosen).reverse();
    if (!side.posts) out.push(loading('Loading the latest posts'));
    if (posts.length) {
      const feedBox = el('ol', 'feed');
      out.push(section('Latest posts', `${plural(posts.length, 'post')} in the last day`, feedBox));
      box.replaceChildren(...out);
      feed(feedBox, posts, now);
      return;
    }
    box.replaceChildren(...out);
  }
  // What dibs saw the agent do, newest first (src/trail.mjs): commits, merges, releases, uploads,
  // test suites and deploys, from git, its transcript and dibs run. Labelled as dibs's record, so
  // it's never read as the agent's own words.
  function trailCard(items) {
    const card = el('div', 'card trail');
    card.append(el('p', 'trail-head', 'Seen by dibs'));
    for (const x of [...items].reverse()) {
      const li = el('div', `earlier-post${x.ok ? '' : ' failed'}`);
      li.append(el('time', null, clock(x.at)), el('span', null, `${x.text}${x.repo ? ` in ${x.repo}` : ''}`));
      card.append(li);
    }
    return card;
  }
  // An empty screen: what's missing, and how it fills.
  // While a view's data is on its way: a small spinner, shown only once the wait
  // passes 150 ms (app.css), so a quick answer never flashes it.
  function loading(what) {
    const p = el('p', 'loading');
    p.setAttribute('role', 'status');
    p.append(el('span', 'spin'), el('span', null, what));
    return p;
  }

  function quiet(title, detail) {
    const q = el('div', 'quiet');
    q.append(el('p', 'quiet-title', title), el('p', 'empty', detail));
    return q;
  }

  // ---- Queues: a tab per busy resource, each a standings table ------------------

  // The app's resource colors (enum Tint in app/Dibs/Views/Theme.swift).
  const TINT = { sim: '#2F5BFF', 'sim-own': '#8A4DFF', 'xcode-build': '#00C266', playwright: '#FF3EA5', test: '#00B8F5', deploy: '#FF8A00', heavy: '#64748B' };
  const SPARE = ['#00D1B2', '#B44DFF', '#3DDC84', '#4D7CFF', '#E879F9'];
  const tint = r => TINT[r] || (r === 'files' || r.startsWith('files:') ? '#C4F235' : SPARE[djb2(r) % SPARE.length]);
  function resDot(r) { const d = el('span', 'res-dot'); d.style.background = tint(r); return d; }
  let qTab = null;
  const ordinal = n => (n === 1 ? 'Next' : `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`);
  function queuesView() {
    const box = $('v-queues');
    const now = data.now;
    const qs = queuesOf(data.jobs);
    const waiting = data.jobs.filter(j => j.state === 'waiting').length;
    $('summary').textContent = qs.length ? `${plural(qs.length, 'queue')} in use, ${waiting} waiting. ${press()} a row for its job.` : 'Every queue is free.';
    const out = [];
    if (qs.length) {
      if (!qs.some(q => q.res === qTab)) qTab = qs[0].res;
      const tabs = el('div', 'seg tabs');
      for (const q of qs) {
        const b = button('seg-btn', '', () => { qTab = q.res; renderView(); });
        b.append(resDot(q.res), resName(q.res));
        if (q.waiting.length) b.append(el('span', 'count-pill', String(q.waiting.length)));
        b.setAttribute('aria-pressed', String(q.res === qTab));
        tabs.append(b);
      }
      out.push(tabs);
      const q = qs.find(x => x.res === qTab);
      const clears = q.waiting.length ? null : q.serving.map(j => j.endsAt).filter(Boolean).sort((a, b) => b - a)[0];
      const why = q.waiting.some(j => j.moves?.length);
      const t = el('div', 'tbl-wrap');
      const tb = el('table', 'tbl standings');
      const hr = el('tr');
      for (const [c, cls] of [['Place', ''], ['Agent', ''], ...(why ? [['Why this place', '']] : []), ['Starts', 'num']]) { const th = el('th', cls, c); th.scope = 'col'; hr.append(th); }
      tb.append(el('thead'));
      tb.firstChild.append(hr);
      const body = el('tbody');
      const row = (j, place, starts) => {
        const tr = el('tr', 'pick');
        tr.tabIndex = 0;
        tr.setAttribute('role', 'button');
        const open = () => jobSheet(j.id);
        tr.addEventListener('click', open);
        tr.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
        const who = el('td');
        const line = el('div', 'st-who');
        line.append(el('span', `dot ${j.state === 'waiting' ? 'waiting' : j.state === 'paused' ? 'paused' : 'running'}`), el('b', null, j.who));
        who.append(line, el('div', 'st-what', [j.purpose || j.cmd, q.res === 'files' && j.res.filter(r => r.startsWith('files:')).map(fileName).join(', ')].filter(Boolean).join(' · ')));
        const cells = [el('th', 'st-place', place), who];
        if (why) cells.push(el('td', 'st-why', j.moves?.map(m => `${m.dir === 'up' ? 'Up' : 'Down'} ${m.amount}: ${m.reason || m.label}`).join('; ') || ''));
        cells.push(el('td', 'num', starts));
        tr.append(...cells);
        return tr;
      };
      for (const j of q.serving) body.append(row(j, j.state === 'paused' ? 'Paused' : 'Now', `${doneOf(j)}${j.endsAt ? `ends ~${clock(j.endsAt)}` : `for ${inFor(now - (j.started || now))}`}`));
      q.waiting.forEach((j, i) => body.append(row(j, ordinal(i + 1), j.startsAt && j.startsAt > now ? `~${clock(j.startsAt)}` : j.startsText && j.startsText !== 'unknown' ? j.startsText : 'not known yet')));
      tb.append(body);
      t.append(tb);
      out.push(section(resName(q.res), q.waiting.length ? `${plural(q.waiting.length, 'agent')} waiting. ${whyRes(q.res)}.` : clears ? `Free around ${clock(clears)}` : 'Nobody waiting', t));
    } else out.push(quiet('Every queue is free.', 'Agents take turns here when two want the same thing: the simulator, a build, a deploy, a file.'));
    const caps = (data.caps || []).filter(c => !chosen || c.who === chosen);
    if (caps.length) {
      const list = el('div', 'list');
      for (const c of caps) {
        const r = el('div', 'lrow still');
        const main = el('span', 'l-main');
        main.append(el('b', null, c.who), ` runs ${c.prio === 'idle' ? 'only when nothing else is waiting' : 'behind others'}${c.by ? `, set by ${c.by}` : ''}.`);
        const key = `cap-${c.who}`;
        const b = button('btn small', 'Let it run normally', () => post('/api/cap', { agent: c.who, prio: 'off' }, key));
        b.disabled = busy.has(key);
        r.append(main);
        if (canAct()) r.append(b);
        list.append(r);
      }
      out.push(section('Held back', 'dibs cap', list));
    }
    box.replaceChildren(...out);
  }

  // ---- Schedule: a channel per resource, like a TV guide ------------------------

  // What ran in the last two hours (the Mac app's guide's window) left of the red line at now, what's on through it,
  // what waits after it. One channel per resource; every file lease shares one.
  const GUIDE_BACK = 2 * 36e5;
  // A phone shows the last hour and a little after now: the same two hours would leave each bar a quarter of the pixels.
  const PHONE = matchMedia('(max-width: 600px)');
  const PHONE_BACK = 36e5, PHONE_AHEAD = 20 * 6e4;
  function scheduleView() {
    const box = $('v-schedule');
    const phone = PHONE.matches;
    const now = data.now, lo = now - (phone ? PHONE_BACK : GUIDE_BACK);
    const chans = new Map();
    const chan = r => { const k = r.startsWith('files:') ? 'files' : r; if (!chans.has(k)) chans.set(k, { res: k, progs: [] }); return chans.get(k); };
    // Past runs: each end event with the start it closes.
    const evs = side.today?.events || [];
    const starts = new Map(evs.filter(e => e.kind === 'start').map(e => [`${e.id}`, e]));
    for (const e of evs) {
      if (e.kind !== 'end' || e.at < lo) continue;
      const from = starts.get(`${e.id}`)?.at ?? e.at - (e.ms || 0);
      for (const r of e.res || []) chan(r).progs.push({ kind: e.code && e.code !== 0 ? 'failed' : 'ran', who: e.who || 'dibs', from: Math.max(lo, from), to: e.at, start: from, id: e.id, what: e.purpose || e.cmd || '', code: e.code ?? null });
    }
    for (const j of data.jobs) for (const r of j.res) {
      if (j.state === 'waiting') {
        const from = j.startsAt && j.startsAt > now ? j.startsAt : now;
        chan(r).progs.push({ kind: 'wait', who: j.who, from, to: from + (j.est || 10 * 6e4), job: j });
      } else chan(r).progs.push({ kind: j.state === 'paused' ? 'paused' : 'run', who: j.who, from: Math.max(lo, j.started || now), to: j.endsAt || now + 5 * 6e4, open: !j.endsAt, job: j });
    }
    const list = [...chans.values()].sort((a, b) => resName(a.res).localeCompare(resName(b.res)));
    const span = phone ? 'hour' : 'two hours';
    $('summary').textContent = list.length ? `What ran in the last ${span}, what's on now, and what's waiting. ${press()} a job to change it.` : '';
    if (!list.length) return box.replaceChildren(quiet(`Nothing ran in the last ${span} and nothing is waiting.`, 'Runs show up here as agents take their turns.'));
    const hi = phone ? now + PHONE_AHEAD : Math.max(now + 45 * 6e4, ...list.flatMap(c => c.progs.map(p => p.to)).filter(t => t < now + 6 * 36e5)) + 5 * 6e4;
    // The past gets no more of the width than what's on and coming: a quiet evening
    // shouldn't push now to the right edge. A phone always shows its whole hour.
    const from = phone ? lo : Math.max(lo, Math.min(now - 30 * 6e4, ...list.flatMap(c => c.progs.map(p => p.from))), now - (hi - now));
    const at = t => ((Math.min(hi, Math.max(from, t)) - from) / (hi - from)) * 100;
    const step = [15, 30, 60, 120].map(m => m * 6e4).find(st => (hi - from) / st <= 7) || 18e4 * 40;
    const guide = el('div', 'guide card');
    const head = el('div', 'g-row g-head');
    const axis = el('div', 'g-track');
    for (let t = Math.ceil(from / step) * step; t < hi; t += step) if (Math.abs(at(t) - at(now)) > 6) { const k = el('span', 's-tick', clock(t)); k.style.left = `${at(t)}%`; axis.append(k); }
    const tag = el('span', 's-nowtag', 'Now');
    tag.style.left = `${at(now)}%`;
    axis.append(tag);
    head.append(el('span', 'g-name'), axis);
    guide.append(head);
    for (const c of list) {
      const r = el('div', 'g-row');
      const name = el('span', 'g-name');
      name.append(resDot(c.res), resName(c.res));
      const track = el('div', 'g-track');
      for (let t = Math.ceil(from / step) * step; t < hi; t += step) { const g = el('i', 's-grid'); g.style.left = `${at(t)}%`; track.append(g); }
      // Jobs at once each get a row of their own (deploys run one per project), never one bar over another.
      const lanes = packLanes(sittings(c.progs.filter(p => p.to >= from)));
      const shown = lanes.slice(0, MAX_LANES), rest = lanes.slice(MAX_LANES).flat();
      track.style.height = `${Math.max(1, shown.length) * LANE_H + 12}px`;
      shown.forEach((lane, i) => {
        for (const p of lane) {
          // Under a minute of history is a thin tick, not a pill that reads as a broken bar.
          const tick = !p.job && p.to - p.start < TICK_UNDER && p.runs.length === 1;
          const b = el('button', `prog k-${p.kind}${p.open ? ' open' : ''}${tick ? ' tick' : ''}`);
          if (!tick) barLabels.all.set(b, barLabels(p));
          b.type = 'button';
          b.style.left = `${at(p.from)}%`;
          b.style.width = tick ? '' : `${Math.max(0.6, at(p.to) - at(p.from))}%`;
          b.style.top = `${i * LANE_H + 6}px`;
          b.title = progTip(p);
          b.setAttribute('aria-label', progTip(p).replace(/\n/g, '. '));
          // A job of now opens its sheet; one that ran says what it was (a tap has no hover).
          b.addEventListener('click', () => (p.job ? jobSheet(p.job.id) : runSheet(c.res, p)));
          track.append(b);
        }
      });
      if (rest.length) {
        const more = el('button', 'g-more', `+${rest.length}`);
        more.type = 'button';
        more.title = rest.map(p => progTip(p).split('\n')[0]).join('\n');
        more.addEventListener('click', () => runSheet(c.res, null, rest));
        name.append(more);
      }
      const nowLine = el('i', 's-now');
      nowLine.style.left = `${at(now)}%`;
      track.append(nowLine);
      r.append(name, track);
      guide.append(r);
    }
    const legend = el('div', 'legend');
    legend.append(el('i', 'key k-ran'), 'Ran', el('i', 'key k-run'), 'On now', el('i', 'key k-wait'), 'Waiting', el('i', 'key k-failed'), 'Failed');
    box.replaceChildren(section('Channels', legend, guide));
    // Each bar shows the longest of its labels that fits whole; none fits, nothing, and the tooltip or a tap says who.
    for (const [b, options] of barLabels.all) {
      b.textContent = options.find(text => { b.textContent = text; return b.scrollWidth <= b.clientWidth; }) ?? '';
    }
    barLabels.all.clear();
    // The axis's times never run into each other or into Now: on a phone, every other one goes.
    let right = -Infinity;
    const nowBox = tag.getBoundingClientRect(), end = axis.getBoundingClientRect().right;
    for (const k of axis.querySelectorAll('.s-tick')) {
      const r = k.getBoundingClientRect();
      if (r.left < right + 8 || r.right > end || (r.right > nowBox.left - 6 && r.left < nowBox.right + 6)) k.hidden = true;
      else right = r.right;
    }
  }

  // The Mac app's guide's rules (app/Dibs/Views/ScheduleView.swift Channel):
  // runs by one agent less than SITTING apart are one bar, each bar takes the
  // first row free at its start, and past MAX_LANES rows the rest are a +N.
  const SITTING = 30e3, MAX_LANES = 4, LANE_H = 30, TICK_UNDER = 6e4;
  function sittings(progs) {
    const out = [], cur = new Map();
    for (const p of [...progs].sort((a, b) => a.from - b.from)) {
      const past = p.kind === 'ran' || p.kind === 'failed';
      const c = past && cur.get(p.who);
      if (c && p.from - c.to < SITTING) {
        c.to = Math.max(c.to, p.to);
        c.runs.push(p);
        if (p.kind === 'failed') c.kind = 'failed';
        continue;
      }
      const bar = { ...p, start: p.start ?? p.from, runs: [p] };
      if (past) cur.set(p.who, bar);
      out.push(bar);
    }
    return out;
  }
  function packLanes(bars) {
    const lanes = [];
    for (const b of [...bars].sort((x, y) => x.from - y.from)) {
      const lane = lanes.find(l => l.at(-1).to <= b.from);
      if (lane) lane.push(b); else lanes.push([b]);
    }
    return lanes;
  }
  // A past run's details, every run of a merged bar, or what a +N hides, for a
  // tap where there's no hover: one row per run with its time, length and exit.
  function runSheet(res, p, list = null) {
    const d = $('job');
    const facts = el('dl', 'facts');
    const fact = (k, v) => facts.append(el('dt', null, k), el('dd', null, v));
    for (const q of list || [p]) {
      if (q.job) { fact(`${q.job.who} #${q.job.id}`, progTip(q).split('\n').slice(1).join(', ')); continue; }
      for (const x of q.runs) fact(list ? `${q.who} #${x.id}` : `#${x.id}`, `${clock(x.start)} to ${clock(x.to)}, ${span(x.to - x.start)}${x.code != null ? `, exit ${x.code}` : ''}`);
    }
    const title = el('h2', 'sheet-title', list ? `${list.length} more on ${resName(res)}` : p.runs.length > 1 ? `${p.who}: ${p.runs.length} runs on ${resName(res)}` : `${p.who} on ${resName(res)}`);
    title.id = 'job-title';
    sheetJob = null;
    d.replaceChildren(title, facts, sheetClose());
    if (!d.open) d.showModal();
  }

  // A bar's labels, longest first: the agent's name, then what's still worth
  // reading when it won't fit. A merged bar: how many runs (and failures). One
  // run: the session's short suffix, how agents tell each other apart ("0b").
  function barLabels(p) {
    const n = p.runs.length, failed = p.runs.filter(x => x.kind === 'failed').length;
    const short = p.who.split('-').at(-1);
    if (n > 1) return [`${p.who}: ${n} runs${failed ? `, ${failed} failed` : ''}`, `${n} runs${failed ? `, ${failed} failed` : ''}`, `${n} runs`, `${short} \u00d7${n}`, `\u00d7${n}`];
    return [p.who, short];
  }
  barLabels.all = new Map();

  // Agent, job, what it was, when, how long, and how it ended or where it waits.
  function progTip(p) {
    const j = p.job;
    if (j) {
      const what = j.purpose || j.cmd || '';
      const when = j.state === 'waiting' ? `waiting, #${j.place} in line${j.startsAt ? `, starts ~${clock(j.startsAt)}` : ''}`
        : `${doneOf(j)}started ${clock(j.started || p.from)}${j.endsAt ? `, ends ~${clock(j.endsAt)}` : ''}, ${inFor(data.now - (j.started || p.from))} so far${j.state === 'paused' ? ', paused' : ''}`;
      return `${j.who}: #${j.id}${what ? ` ${what}` : ''}\n${when}`;
    }
    const n = p.runs.length, failed = p.runs.filter(x => x.kind === 'failed').length;
    const first = p.runs[0], what = first.what ? ` ${first.what}` : '';
    const ended = n > 1 ? `${n} runs${failed ? `, ${failed} failed` : ''}` : first.code != null ? `exit ${first.code}` : 'ended';
    return `${p.who}: ${n > 1 ? `#${first.id} to #${p.runs.at(-1).id}` : `#${first.id}`}${what}\n${clock(p.start)} to ${clock(p.to)}, ${span(p.to - p.start)}, ${ended}`;
  }

  // ---- A job's sheet: what it is, and boost, pause, resume, stop ----------

  // forceOffer: the job whose pause was refused as risky, so its sheet offers Pause anyway.
  // Drawn by drawSheet, since post() redraws the sheet while the call runs.
  let sheetJob = null, confirming = false, forceOffer = null;
  function jobSheet(id) {
    sheetJob = id;
    confirming = false;
    forceOffer = null;
    drawSheet();
    const d = $('job');
    if (!d.open) d.showModal();
  }
  function drawSheet() {
    const d = $('job');
    const j = data?.jobs.find(x => x.id === sheetJob);
    if (!j) {
      d.replaceChildren(el('h2', 'sheet-title', `#${sheetJob} is gone`), el('p', 'sheet-text', 'It ended or left the line.'), sheetClose());
      return;
    }
    const key = `job-${j.id}`, wait = j.state === 'waiting';
    const title = el('h2', 'sheet-title', j.purpose || j.cmd || j.res.join(', '));
    title.id = 'job-title';
    const facts = el('dl', 'facts');
    const fact = (k, v) => { if (v) facts.append(el('dt', null, k), el('dd', null, v)); };
    fact('Agent', `${j.who}${j.label && j.label !== j.who ? ` (${j.label})` : ''}`);
    fact('Job', `#${j.id}, ${j.state}${j.kind === 'hold' ? ' (a hold)' : ''}`);
    fact('Needs', j.res.map(r => r.replace(/^files:/, 'file ')).join(', '));
    fact('Command', j.cmd);
    fact('Folder', j.project);
    fact(wait ? 'Waiting' : 'Started', wait ? `${j.queued ? `since ${clock(j.queued)}, ` : ''}#${j.place} in line${j.startsAt ? `, starts ~${clock(j.startsAt)}` : ''}` : j.started ? `${clock(j.started)}, ${inFor(data.now - j.started)} ago` : '');
    fact('Progress', !wait && j.progress && j.ends);
    fact('Ends', !wait && (j.endsAt ? `~${clock(j.endsAt)}` : j.ends));
    fact('Why', j.blocked || j.headline);
    // dibs why and dibs when, for this one job: what it waits for, and how its place was worked out.
    fact('Waiting for', wait && j.waitingFor);
    fact('Priority', j.prio && j.prio !== 'normal' ? j.prio : '');
    fact('Paused', j.paused);
    if (wait && j.moves?.length) {
      const ul = el('ul', 'moves');
      for (const mv of j.moves) {
        const li = el('li', mv.dir === 'up' ? 'up' : 'down', `${mv.dir === 'up' ? 'Up' : 'Back'} ${mv.amount || ''}${mv.reason ? `: ${mv.reason}` : mv.label ? `: ${mv.label}` : ''}`.replace(/ +:/, ':'));
        li.prepend(icon(mv.dir === 'up' ? 'arrow-up' : 'arrow-down'));
        ul.append(li);
      }
      facts.append(el('dt', null, 'Why this place'), el('dd', null));
      facts.lastChild.append(ul);
    }
    if (!canAct()) { d.replaceChildren(title, facts, el('p', 'sheet-note', LOOK_ONLY), sheetClose()); return; }
    const acts = el('div', 'sheet-acts');
    const dis = busy.has(key);
    const boost = (p, label) => { const b = button('btn', label, () => post(`/api/jobs/${j.id}/boost`, { prio: p }, key)); b.disabled = dis; return b; };
    acts.append(boost('urgent', 'Go first'), boost('normal', 'Normal place'), boost('low', 'Let others go first'));
    if (!wait) {
      const paused = j.state === 'paused';
      const b = button('btn', paused ? 'Resume' : 'Pause', async () => {
        const r = await post(`/api/jobs/${j.id}/${paused ? 'resume' : 'pause'}`, {}, key);
        // Refused as risky to freeze (a simulator, a deploy): the same --force the CLI offers.
        if (r?.error && /--force/.test(r.error) && sheetJob === j.id) { forceOffer = j.id; drawSheet(); }
      });
      b.disabled = dis;
      acts.append(b);
      if (!paused && forceOffer === j.id) {
        const again = button('btn', 'Pause anyway', async () => {
          const r = await post(`/api/jobs/${j.id}/pause`, { force: true }, key);
          if (r && !r.error && sheetJob === j.id) { forceOffer = null; drawSheet(); }
        });
        again.disabled = dis;
        acts.append(again);
      }
    }
    const stop = button(`btn ${confirming ? 'primary' : 'danger'}`, confirming ? (wait ? 'Yes, take it out' : 'Yes, stop it') : (wait ? 'Take out of line' : 'Stop'), async () => {
      if (!confirming) { confirming = true; return drawSheet(); }
      confirming = false;
      const r = await post(`/api/jobs/${j.id}/stop`, { expect: wait ? 'waiting' : 'running' }, key);
      if (r && !r.error) d.close();
    });
    stop.disabled = dis;
    acts.append(stop);
    const note = el('p', 'sheet-note', confirming
      ? (wait ? `${j.who}'s dibs gets told it was taken out, and its command never runs.` : `This ends ${j.who}'s command and everything it started. It can't be undone.`)
      : 'Each runs the same dibs command you would, and the history says you did it.');
    d.replaceChildren(title, facts, acts, note, sheetClose());
  }
  function sheetClose() {
    const b = button('sheet-x', 'Close', () => $('job').close());
    b.setAttribute('aria-label', 'Close');
    return b;
  }
  $('job').addEventListener('close', () => { sheetJob = null; confirming = false; forceOffer = null; });
  $('viewer').addEventListener('close', () => { viewing = null; });
  $('viewer').addEventListener('click', e => { if (e.target === $('viewer')) $('viewer').close(); });
  $('job').addEventListener('click', e => { if (e.target === $('job')) $('job').close(); });

  // ---- Questions -----------------------------------------------------------

  function questions() {
    const box = $('v-questions');
    const q = side.questions;
    if (!q) return box.replaceChildren(loading('Loading questions'));
    const open = q.questions.filter(x => x.state === 'open');
    const done = q.questions.filter(x => x.state !== 'open').slice(0, 12);
    $('summary').textContent = open.length
      ? `${plural(open.length, 'question')} waiting. Agents ask these only at one-way doors; the agent that asked gets your answer with its next tool call.`
      : 'Nothing waiting for you. Agents ask here only before something they can\'t undo.';
    if (q.hours) $('summary').append(` Your hours are ${q.hours.start} to ${q.hours.end}; outside them, questions below urgent wait for morning.`);
    const out = [];
    // dibs sends them most pressing first, each project's together (groups); with more than one
    // project, each gets its name above its first question.
    const projects = new Set(open.map(x => x.project ?? null));
    let heading;
    for (const x of open) {
      if (projects.size > 1 && (x.project ?? null) !== heading) out.push(el('h2', 'ask-project', x.project || 'No project'));
      heading = x.project ?? null;
      const w = el('div', 'ticket-wrap ask-wrap');
      w.append(askCard(x));
      out.push(w);
    }
    if (done.length) {
      const sec = el('section');
      sec.append(el('div', 'sec-head'));
      sec.firstChild.append(el('h2', null, 'Answered lately'));
      const list = el('div', 'list');
      for (const x of done) {
        const r = el('div', 'lrow still');
        const main = el('span', 'l-main');
        main.append(el('b', null, x.agent || x.who), ` ${x.text}`);
        r.append(main, el('span', 'l-side', x.state === 'answered' ? `${x.answeredBy && x.answeredBy !== 'the person' ? `${x.answeredBy}: ` : ''}${x.answer}` : x.state));
        list.append(r);
      }
      sec.append(list);
      out.push(sec);
    }
    const kept = decisionsSection();
    if (kept) out.push(kept);
    if (!out.length) out.push(quiet('No questions yet.', "When an agent needs a decision only you can make, it asks here."));
    box.replaceChildren(...out);
  }

  // What's been decided and stays decided: agents asking the same thing in the same project
  // get this answer instead of you (src/decisions.mjs). Revoking one makes the next agent ask.
  const DECISIONS_SHOWN = 40;
  let confirmRevoke = null;
  function decisionsSection() {
    const list = (side.decisions?.decisions || []).filter(x => !x.revoked).slice(0, DECISIONS_SHOWN);
    if (!list.length) return null;
    const sec = el('section');
    sec.append(el('div', 'sec-head'));
    sec.firstChild.append(el('h2', null, 'Decided'), el('span', 'sec-note', 'Agents asking these again get this answer instead of you'));
    const rows = el('div', 'list');
    for (const x of list) {
      const r = el('div', 'lrow still');
      const main = el('span', 'l-main');
      main.append(el('b', null, x.answer != null ? `${x.text} ${x.answer}` : x.text));
      main.append(el('span', 'l-note', `${x.by === 'the person' ? 'you' : x.by}, ${dayName(x.at)}${x.why ? `: ${x.why}` : ''}. ${x.project}`));
      r.append(main);
      if (canAct()) {
        const key = `d-${x.id}`;
        const sure = confirmRevoke === x.id;
        const b = button(`btn small${sure ? ' danger' : ''}`, sure ? 'Yes, revoke' : 'Revoke', async () => {
          if (!sure) { confirmRevoke = x.id; return questions(); }
          confirmRevoke = null;
          await post(`/api/decisions/${x.id}/revoke`, {}, key);
        });
        b.disabled = busy.has(key);
        r.append(b);
      }
      rows.append(r);
    }
    sec.append(rows);
    return sec;
  }

  function askCard(x) {
    const key = `q-${x.id}`;
    const card = el('article', 'ask ticket');
    const head = el('div', 'ask-head');
    // Agents that asked the same thing since were folded into this one: one answer reaches them all.
    const also = x.askers?.length ? `, and ${x.askers.map(a => a.agent || a.who).join(', ')} asked the same` : '';
    head.append(el('b', null, x.agent || x.who), el('span', 'ask-meta', `asked ${ago(nowAt() - x.asked)}${also}${x.prio && x.prio !== 'normal' ? `, ${x.prio}` : ''}${x.waiting ? ', waiting on you now' : ''}`));
    if (x.held) head.append(el('span', 'pill done', 'held for your hours'));
    // The question is the card: never options under nothing.
    card.append(head, el('p', 'ask-text', x.text || 'The agent sent no question with this.'));
    if (x.why) card.append(el('p', 'ask-why', x.why));
    if (x.needsYou) card.append(el('p', 'ask-undo', `Only you can: ${x.needsYou}`));
    else if (x.cantUndo) card.append(el('p', 'ask-undo', `Can't be undone: ${x.cantUndo}`));
    const row = el('div', 'ask-opts');
    for (const o of x.options || []) {
      const b = button(`btn${o === x.recommend ? ' primary' : ''}`, o === x.recommend ? `${o} (recommended)` : o, () => post(`/api/questions/${x.id}/answer`, { text: o, ...(typeof x.text === 'string' && { asked: x.text }) }, key));
      b.disabled = busy.has(key);
      row.append(b);
    }
    const form = el('form', 'say');
    const input = el('input');
    input.placeholder = x.options?.length ? 'Or answer in your own words' : 'Your answer';
    input.dataset.keep = `ask-${x.id}`;
    input.maxLength = 4000;
    input.setAttribute('aria-label', `Answer ${x.agent || x.who}`);
    const send = el('button', 'btn', 'Send');
    send.type = 'submit';
    form.append(input, send);
    form.addEventListener('submit', e => { e.preventDefault(); if (input.value.trim()) post(`/api/questions/${x.id}/answer`, { text: input.value, ...(typeof x.text === 'string' && { asked: x.text }) }, key); });
    const not = button('btn quiet', 'Not now', () => post(`/api/questions/${x.id}/dismiss`, {}, key));
    not.disabled = busy.has(key);
    row.append(not);
    card.append(...(canTalk() ? [row, form] : [el('p', 'ask-why', 'Answer this on your Mac.')]));
    return card;
  }

  // ---- Messages ------------------------------------------------------------
  // One conversation per agent: what it said to you and what you said to it. What agents
  // tell each other and what dibs tells agents are their own streams, quiet, below the
  // agents. Questions waiting on you sit above everything.

  // The desk: the agent that answers for dibs (Chat.desk in the app).
  const DESK = 'desk';
  const nameOfThread = to => (to === DESK ? 'dibs' : to);
  // The left list's two streams, picked like a thread.
  const BETWEEN = '#between', DIBS = '#dibs', NEW = '#new';
  let streamFor = '', picked = new Set(), openAsk = null, everyone = false;
  const narrow = () => matchMedia('(max-width: 760px)').matches;
  // A thread's conversation with the person: no receipts (they go under the message they're
  // about) and no other agent's messages (those are in Between agents).
  // A worded answer is also copied in as a message to the agent; the answer line already shows it.
  // A vote's note to the asker is the agent's to read: the poll above it shows the count.
  const talkOf = th => th.messages.filter(m => !m.by && !m.vote && m.kind !== 'delivered' && !(m.kind === 'message' && /^\(answering your question #\d+\) /.test(m.text)));
  // How a message sent now reaches the agent (reach, from dibs threads --json; older dibs: guessed).
  const reachOf = th => th.reach || (!th.alive ? 'ended' : th.listening ? 'listening' : 'working');
  const sub = th => th.to !== th.agent && th.to.startsWith(`${th.agent}/`);
  const REACH = {
    listening: 'Listening. It gets messages within seconds.',
    working: 'Working. It gets messages at its next step.',
    idle: "Idle and not listening. It won't see messages until it works again.",
    ended: 'Not running. Messages wait in case it comes back.',
    command: 'Not a Claude Code session. It gets messages with its next dibs command.',
  };
  const REACH_SHORT = { listening: 'listening', working: 'working', idle: 'idle, not listening', ended: 'not running', command: 'outside Claude Code' };
  const VIA = { tool: 'with its next step', stop: 'as it finished its turn', listen: 'while it was listening', say: 'when it ran dibs say', command: 'with its next dibs command' };
  const WAITING = {
    listening: 'Not delivered yet. It gets it within seconds.',
    working: 'Waiting for its next step.',
    idle: "Not delivered: it's idle and not listening.",
    ended: 'Not delivered: it isn\'t running.',
    command: 'Waiting for its next dibs command.',
  };
  // Delivery in plain words, for a message from you or between agents. receipt: the old
  // "delivered" line about it, for dibs from before deliveredAt.
  function delivered(m, reach, receipt) {
    if (m.state === 'queued') return WAITING[reach] || 'Not delivered yet.';
    if (m.state === 'expired') return 'Never reached it.';
    const at = m.deliveredAt || receipt?.at;
    const how = VIA[m.via] || (receipt ? receipt.text.replace(/^got it /, '') : '');
    return at ? `Delivered ${ago(data.now - at)}${how ? `, ${how}` : ''}.` : 'Delivered.';
  }

  function messages() {
    const box = $('v-messages');
    const t = side.threads;
    if (!t) return box.replaceChildren(loading('Loading messages'));
    const asks = (side.questions?.questions || []).filter(x => x.state === 'open');
    const all = t.threads.filter(x => talkOf(x).length || x.to === DESK);
    // An agent picked on the rail opens its conversation, even one with nothing in it yet.
    if (chosen) thread = chosen;
    const unread = all.reduce((n, x) => n + x.unread, 0);
    const askers = [...new Set(asks.map(x => x.agent || x.who))];
    $('summary').textContent = askers.length === 1 ? `${askers[0]} is waiting on your answer.`
      : askers.length ? `${askers.length} agents are waiting on your answers.`
      : unread ? `${plural(unread, 'unread message')} from agents.` : 'Nothing is waiting on you.';
    // Nobody to talk to yet: the box to write the first message in, where the person can send one.
    if (!thread && !narrow()) thread = all.find(x => x.to === DESK)?.to || all[0]?.to || (canTalk() ? NEW : BETWEEN);

    const out = [];
    // The oldest question, small enough to leave room for the conversations; the whole ask on a click.
    if (asks.length) {
      const sec = el('section', 'waiting-on-you');
      const x = asks[0];
      const w = el('div', `ticket-wrap ask-wrap compact${openAsk === x.id ? ' open' : ''}`);
      const card = askCard(x);
      const more = button('linkish', openAsk === x.id ? 'Less' : 'Why, and answer in your own words', () => { openAsk = openAsk === x.id ? null : x.id; renderView(); });
      card.querySelector('.ask-head').append(more);
      w.append(card);
      sec.append(w);
      if (asks.length > 1) sec.append(button('linkish', `${plural(asks.length - 1, 'more question')} waiting`, () => go('questions', '')));
      out.push(sec);
    }
    const talk = el('div', `talk${thread ? ' open' : ''}`);
    talk.append(threadList(all, t), pane(all, t));
    out.push(talk);
    box.replaceChildren(...out);
    // The panes end at the window's bottom edge, so the box to write in is always on screen.
    if (!narrow()) requestAnimationFrame(() => {
      const top = talk.getBoundingClientRect().top + (document.querySelector('.panel')?.scrollTop || 0);
      talk.style.height = `${Math.max(380, innerHeight - top - 28)}px`;
      // Newest at the bottom, scrolled to once the pane has its final height.
      for (const log of talk.querySelectorAll('.msgs')) log.scrollTop = log.scrollHeight;
    });
  }

  // A subagent's name as its row and header say it: its own name, and its tag when it has one.
  const subName = x => { const o = dibsThreads.ownName(x); return o.tag ? `${o.name} #${o.tag.slice(0, 4)}` : o.name; };
  // The small mark that says a row is a subagent, not a session.
  const subMark = () => { const m = el('span', 'sub-mark', 'sub'); m.title = 'A subagent: Claude Code started it inside the session above'; return m; };

  // How long a live agent has been running, or when a finished one started.
  const runFor = d => (!d.started ? '' : d.live ? `running ${span(data.now - d.started)}` : `started ${ago(data.now - d.started)}`);
  // The progress task's due time as it stands: overdue is the only loud one.
  function taskWhen(d) {
    const k = d.task;
    if (d.taskDue === 'done') return el('span', 'about-when', `done ${ago(data.now - k.at)}`);
    if (d.taskDue === 'overdue') return el('span', 'about-when late', k.eta ? `overdue ${span(data.now - k.eta)}` : 'overdue');
    if (d.taskDue === 'due') return el('span', 'about-when', `due in ${inFor(k.eta - data.now)}`);
    return el('span', 'about-when', `posted ${ago(data.now - k.at)}`);
  }
  const taskLine = (d, tag) => {
    const line = el(tag, 'about-task');
    const what = el('span', 'about-task-text');
    what.append(el('b', null, d.task.name), d.task.text ? ` ${d.task.text}` : '');
    line.append(what, taskWhen(d));
    return line;
  };
  const doingLine = (d, tag) => {
    const line = el(tag, 'about-now');
    line.append(el('span', 'about-now-text', d.doing.text), el('span', 'about-when', ago(data.now - d.doing.at)));
    return line;
  };

  // A row's description under its name: what the agent is, what it's doing now, and its open task.
  function aboutLines(x) {
    const d = dibsThreads.describe(x, data.now);
    const out = [];
    if (d.title) out.push(el('span', 'thread-title', d.title));
    const meta = sub(x) ? [d.kindWords, d.finished && 'finished'] : [...d.facts, runFor(d)];
    if (meta.some(Boolean)) out.push(el('span', 'thread-meta', meta.filter(Boolean).join(' · ')));
    if (d.doing) out.push(doingLine(d, 'span'));
    if (d.task && d.taskDue !== 'done') out.push(taskLine(d, 'span'));
    return out;
  }

  // The open conversation's card: what the agent is, what it was asked (folded to two lines), and where it's at.
  let openAsked = null;
  function aboutCard(th) {
    const d = dibsThreads.describe(th, data.now);
    const card = el('div', 'about');
    if (d.title) card.append(el('p', 'about-title', d.title));
    const meta = [...d.facts, sub(th) && d.finished ? 'finished' : runFor(d)].filter(Boolean);
    if (meta.length) card.append(el('p', 'about-meta', meta.join(' · ')));
    // The kind is already the subagent's name in the header: here, what that kind may do, and whose it is.
    if (d.kindWords || d.lead) card.append(el('p', 'about-meta', [d.kindWords && `${d.kindWords}.`, d.lead && `Started by ${d.lead}.`].filter(Boolean).join(' ')));
    if (d.brief) card.append(el('p', 'about-meta', `Brief: ${d.brief}`));
    if (d.doing) card.append(doingLine(d, 'p'));
    if (d.task) card.append(taskLine(d, 'p'));
    if (d.asked) {
      const open = openAsked === th.to;
      const asked = el('p', `about-asked${open ? ' open' : ''}`);
      asked.append(el('b', null, 'Asked: '), d.asked);
      card.append(asked);
      if (d.asked.length > 160 || d.asked.includes('\n')) {
        const more = button('linkish', open ? 'Less' : 'Show all', () => {
          openAsked = openAsked === th.to ? null : th.to;
          asked.classList.toggle('open', openAsked === th.to);
          more.textContent = openAsked === th.to ? 'Less' : 'Show all';
        });
        card.append(more);
      }
    }
    return card.childElementCount ? card : null;
  }

  function threadList(all, t) {
    const left = el('nav', 'threads');
    left.setAttribute('aria-label', 'Conversations');
    const pick = to => () => { thread = to; chosen = ''; streamFor = ''; go('messages', ''); };
    const fresh = button(`thread new${thread === NEW ? ' on' : ''}`, 'New message', pick(NEW));
    fresh.setAttribute('aria-current', String(thread === NEW));
    if (canTalk()) left.append(fresh);
    // Each session (main agent) at the left edge, its subagents under it on a line that joins them.
    for (const g of dibsThreads.groupThreads(all, t.desk)) {
      if (!g.main) {
        // Only its subagents have written: the session's name heads them, with nothing to open.
        const head = el('div', 'thread-parent');
        head.append(el('b', null, g.name), el('span', 'rail-meta', 'session'));
        left.append(head);
      }
      const rows = [g.main, ...g.subs].filter(Boolean);
      const box = g.subs.length ? el('div', 'thread-group') : left;
      for (const x of rows) {
        const b = el('button', `thread${sub(x) ? ' sub' : ''}`);
        b.type = 'button';
        b.setAttribute('aria-current', String(x.to === thread));
        const reach = reachOf(x);
        const last = talkOf(x).at(-1);
        const top = el('span', 'thread-top');
        const name = el('b', null, ownedName(sub(x) ? subName(x) : nameOfThread(x.to), x.owner));
        top.append(x.to === DESK ? el('span', 'desk-dot', 'd') : el('span', `dot ${reach === 'listening' || reach === 'working' ? 'busy' : 'idle'}`),
          name, el('span', x.unread ? 'rail-meta count-pill hot' : 'rail-meta', x.unread ? String(x.unread) : ago(data.now - x.last)));
        if (sub(x)) {
          top.insertBefore(subMark(), name.nextSibling);
          b.setAttribute('aria-label', `${subName(x)}, subagent of ${x.agent}`);
        }
        b.append(top, ...aboutLines(x), el('span', 'thread-last', last ? `${last.from === 'person' ? `${personName(last)}: ` : ''}${last.text}` : REACH_SHORT[reach]));
        b.addEventListener('click', pick(x.to));
        box.append(b);
      }
      if (box !== left) left.append(box);
    }
    // The two streams nobody has to read: no red, a plain count.
    const stream = (key, title, list, line) => {
      const b = el('button', 'thread stream');
      b.type = 'button';
      b.setAttribute('aria-current', String(thread === key));
      const top = el('span', 'thread-top');
      top.append(el('span'), el('b', null, title), el('span', 'rail-meta', list.length ? String(list.length) : ''));
      const l = list.at(-1);
      b.append(top, el('span', 'thread-last', l ? line(l) : 'Nothing yet'));
      b.addEventListener('click', pick(key));
      return b;
    };
    left.append(el('hr', 'threads-rule'),
      stream(BETWEEN, 'Between agents', t.between || [], m => `${m.from}${m.fromGone ? ' (old name)' : ''} to ${m.to || 'another agent'}: ${m.text}`),
      stream(DIBS, 'From dibs', t.fromDibs || [], m => `To ${m.to}: ${m.text}`));
    return left;
  }

  function pane(all, t) {
    const right = el('section', 'convo');
    const back = button('btn quiet small back', 'All messages', () => { thread = null; chosen = ''; go('messages', ''); });
    if (thread === BETWEEN) return betweenPane(right, back, t.between || []);
    if (thread === DIBS) return dibsPane(right, back, t.fromDibs || []);
    if (thread === NEW) return newPane(right, back, all);
    if (!thread) return right;
    const th = t.threads.find(x => x.to === thread) || { to: thread, agent: thread, alive: true, unread: 0, last: 0, messages: [], reach: agentReach(thread) };
    markRead(th);
    const reach = reachOf(th);
    const head = el('header', 'convo-head');
    const others = (t.between || []).filter(m => m.from === th.to || m.to === th.to || m.from === th.agent).length;
    if (sub(th)) {
      const h = el('h2', null, subName(th));
      h.append(subMark());
      const of = el('span', 'sub-of', 'subagent of ');
      of.append(button('linkish', th.agent, () => { thread = th.agent; chosen = ''; go('messages', ''); }));
      head.append(h, of, el('span', 'sec-note', REACH[reach]));
    } else head.append(el('h2', null, nameOfThread(th.to)), el('span', 'sec-note', th.to === DESK ? 'dibs answers about the machine and the agents' : REACH[reach]));
    if (others) head.append(button('linkish', `${plural(others, 'message')} with other agents`, () => { thread = BETWEEN; streamFor = th.to; chosen = ''; go('messages', ''); }));
    const log = el('ol', 'msgs');
    const receipts = new Map(th.messages.filter(m => m.kind === 'delivered' && m.about).map(m => [m.about, m]));
    const lines = talkOf(th);
    // What came in after the thread was opened is marked, so a reply landing in front of the person shows.
    if (seen.to !== th.to) seen = { to: th.to, at: lines.at(-1)?.at || 0 };
    for (const m of lines) {
      const li = message(m, th, reach, receipts.get(m.id));
      if (m.from !== 'person' && m.at > seen.at) { li.classList.add('new'); li.querySelector('.msg-meta')?.append(', new'); }
      log.append(li);
    }
    if (!lines.length) log.append(el('li', 'msg sys', `Nothing between you and ${nameOfThread(th.to)} yet.`));
    const card = aboutCard(th);
    right.append(back, head, ...(card ? [card] : []), log, composer(th, reach));
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
    return right;
  }

  // An agent on the board with no thread yet: how a message would reach it.
  function agentReach(who) {
    const a = data.agents.find(x => x.who === who);
    return a?.listening ? 'listening' : 'working';
  }

  function composer(th, reach) {
    if (!canTalk()) return el('p', 'compose-to', 'Write to agents from your Mac.');
    const form = el('form', 'say compose');
    const to = el('p', 'compose-to');
    to.append('To ', el('b', null, nameOfThread(th.to)), th.to === DESK ? '' : ` (${REACH_SHORT[reach]})`);
    const input = el('textarea');
    input.rows = 2;
    input.maxLength = 4000;
    input.placeholder = th.to === DESK ? 'Ask dibs' : `Message ${th.to}`;
    input.dataset.keep = `tell-${th.to}`;
    input.setAttribute('aria-label', `Message ${th.to}`);
    const send = el('button', 'btn', 'Send');
    send.type = 'submit';
    send.disabled = busy.has(`tell-${th.to}`);
    const row = el('div', 'compose-row');
    row.append(input, send);
    form.append(to, row);
    const submit = async e => {
      e?.preventDefault();
      if (!input.value.trim()) return;
      const r = await post('/api/tell', { to: th.to, text: input.value }, `tell-${th.to}`);
      if (r && !r.error) { input.value = ''; forget(`tell-${th.to}`); }
    };
    form.addEventListener('submit', submit);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(e); });
    return form;
  }

  // Writing to one agent or several at once: each gets its own copy in its own conversation.
  function newPane(right, back, all) {
    const head = el('header', 'convo-head');
    head.append(el('h2', null, 'New message'));
    const live = new Map();
    for (const x of all) if (x.to !== DESK && reachOf(x) !== 'ended') live.set(x.to, reachOf(x));
    for (const a of data.agents) if (!live.has(a.who)) live.set(a.who, a.listening ? 'listening' : 'working');
    const list = el('fieldset', 'pick-to');
    list.append(el('legend', null, 'To'));
    // Everyone running now (dibs tell --all), including agents that start after this list was drawn.
    const allRow = el('label', 'pick-row');
    const every = el('input');
    every.type = 'checkbox';
    every.checked = everyone;
    const boxes = [];
    const ready = () => { sendBtn.textContent = label(); sendBtn.disabled = !(everyone || picked.size); for (const b of boxes) b.disabled = everyone; };
    every.addEventListener('change', () => { everyone = every.checked; ready(); });
    allRow.append(every, el('b', null, 'Everyone running'), el('span', 'sec-note', 'one message to every agent here now'));
    if (live.size) list.append(allRow);
    for (const [to, reach] of live) {
      const l = el('label', 'pick-row');
      const c = el('input');
      c.type = 'checkbox';
      c.checked = picked.has(to);
      c.disabled = everyone;
      boxes.push(c);
      c.addEventListener('change', () => { c.checked ? picked.add(to) : picked.delete(to); ready(); });
      l.append(c, el('span', null, to), el('span', 'sec-note', REACH_SHORT[reach]));
      list.append(l);
    }
    if (!live.size) list.append(el('p', 'empty', 'No agent is running.'));
    const form = el('form', 'say compose');
    const input = el('textarea');
    input.rows = 3;
    input.maxLength = 4000;
    input.placeholder = 'Message';
    input.dataset.keep = 'tell-new';
    input.setAttribute('aria-label', 'Message');
    const label = () => (everyone ? 'Send to everyone' : picked.size > 1 ? `Send to ${picked.size}` : 'Send');
    const sendBtn = el('button', 'btn', label());
    sendBtn.type = 'submit';
    sendBtn.disabled = !(everyone || picked.size) || busy.has('tell-new');
    const row = el('div', 'compose-row');
    row.append(input, sendBtn);
    form.append(row);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const text = input.value.trim();
      if (text && everyone) {
        const r = await post('/api/tell/all', { text }, 'tell-new');
        if (r && !r.error) { input.value = ''; forget('tell-new'); everyone = false; }
        load();
        return refresh(view, true);
      }
      if (!text || !picked.size) return;
      busy.add('tell-new');
      sendBtn.disabled = true;
      // One by one: each answer says how that agent gets it.
      const said = [], failed = [];
      for (const to of picked) {
        try {
          const r = await T.fetchApi('POST', '/api/tell', { to, text });
          if (r.status === 200) said.push(r.json?.said?.split('\n').filter(Boolean).at(-1) || `queued for ${to}`);
          else failed.push(`${to}: ${r.json?.error || r.status}`);
        } catch (x) { failed.push(`${to}: ${x.message}`); }
      }
      busy.delete('tell-new');
      toast([...said, ...failed.map(f => `Not sent to ${f}`)].join(' '), !!failed.length);
      if (!failed.length) { input.value = ''; forget('tell-new'); picked = new Set(); }
      load();
      refresh(view, true);
    });
    right.append(back, head, list, form);
    return right;
  }

  function betweenPane(right, back, list) {
    const head = el('header', 'convo-head');
    head.append(el('h2', null, 'Between agents'), el('span', 'sec-note', 'What agents tell each other. Nothing here needs you.'));
    if (streamFor) head.append(button('linkish', `Only ${streamFor}. Show all`, () => { streamFor = ''; renderView(); }));
    const reachBy = new Map((side.threads?.threads || []).map(x => [x.to, reachOf(x)]));
    const shown = list.filter(m => !streamFor || m.from === streamFor || m.to === streamFor || m.to?.startsWith(`${streamFor}/`));
    const log = el('ol', 'msgs stream-log');
    for (const m of shown) {
      const li = el('li', 'srow-msg');
      const meta = el('p', 'msg-meta');
      meta.append(el('b', null, m.from), m.fromGone ? ' (no agent answers to this name now)' : '', ' to ', el('b', null, m.to || 'another agent'), `, ${ago(data.now - m.at)}`);
      // Written with plain dibs say, so it reached you, not the agent it was for.
      li.append(meta, clamp(m.text), el('p', `msg-meta${m.state === 'queued' ? ' late' : ''}`, m.viaSay ? 'Sent with dibs say, so it came to you, not to the agent.' : delivered(m, reachBy.get(m.to) || 'working')));
      log.append(li);
    }
    if (!shown.length) log.append(el('li', 'msg sys', 'No agent has messaged another this week.'));
    right.append(back, head, log);
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
    return right;
  }

  function dibsPane(right, back, list) {
    const head = el('header', 'convo-head');
    head.append(el('h2', null, 'From dibs'), el('span', 'sec-note', 'What dibs tells agents about their jobs. Nothing here needs you.'));
    const log = el('ol', 'msgs stream-log');
    for (const m of list) {
      const li = el('li', 'srow-msg');
      const meta = el('p', 'msg-meta');
      meta.append('To ', el('b', null, m.to), `, ${ago(data.now - m.at)}`);
      li.append(meta, clamp(m.text));
      if (m.kind === 'notice') li.append(el('p', 'msg-meta', m.state === 'expired' ? 'Never reached it: it stopped mattering after an hour.' : delivered(m, 'working')));
      log.append(li);
    }
    if (!list.length) log.append(el('li', 'msg sys', 'dibs hasn\'t told any agent anything this week.'));
    right.append(back, head, log);
    requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
    return right;
  }

  // Long text shows four lines until it's clicked.
  function clamp(text) {
    const p = el('p', 'stream-text', text);
    if (text.length > 280 || text.split('\n').length > 4) {
      p.classList.add('clamped');
      p.tabIndex = 0;
      p.title = `${press()} to read it all`;
      const open = () => { p.classList.remove('clamped'); p.removeAttribute('title'); p.tabIndex = -1; };
      p.addEventListener('click', open);
      p.addEventListener('keydown', e => { if (e.key === 'Enter') open(); });
    }
    return p;
  }

  const reading = new Set();
  // The open thread, and its newest message when it was opened.
  let seen = { to: null, at: 0 };
  function markRead(th) {
    // Through the relay it takes Face ID like any message, so it's not asked on every poll.
    if (remote() || !th.unread || reading.has(th.to)) return;
    reading.add(th.to);
    T.fetchApi('POST', '/api/read', { to: th.to }).catch(() => {})
      .finally(() => { reading.delete(th.to); pull('/api/threads', 0).catch(() => {}); });
  }

  // With two or more people (dibs people), the server says who is looking (you) and whose each agent
  // is (owner): another person's agent says whose it is, and another person's words carry their name.
  function youAre() { return side.threads?.you || data?.you || null; }
  function ownedName(name, owner) { return owner && youAre() && owner !== youAre() ? `${name} (${owner}'s)` : name; }
  function personName(m) { return m.person == null || m.person === youAre() ? 'You' : m.person || 'Someone here'; }
  // ---- What a message carries: files, live folders, polls -----------------
  const BADGE = { doing: 'Working on it', done: 'Done', 'needs-you': 'Needs you' };
  const sizeOf = n => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

  // A summary with its details folded under it.
  function folded(summary, body) {
    const box = el('div', 'msg-text folded');
    const more = button('linkish', 'Show details', () => { rest.hidden = !rest.hidden; more.textContent = rest.hidden ? 'Show details' : 'Hide details'; });
    const rest = el('p', 'fold-body', body);
    rest.hidden = true;
    box.append(el('p', 'fold-sum', summary), rest, more);
    return box;
  }

  // A file's bytes as a blob URL, kept for the page's life so a poll's redraw doesn't fetch again.
  // At 127.0.0.1 a plain fetch with the session token; through the relay, JSON pieces of base64
  // (src/web.mjs bytesOf), asked for one after another until the file is whole.
  // The text is read from the blob itself: fetching a blob: URL would need the CSP's connect-src.
  const blobs = new Map();
  function blobOf(path) {
    if (!blobs.has(path)) blobs.set(path, fetchBlob(path).then(blob => ({ blob, url: URL.createObjectURL(blob) })).catch(e => { blobs.delete(path); throw e; }));
    return blobs.get(path);
  }
  const blobUrl = path => blobOf(path).then(x => x.url);
  async function fetchBlob(path) {
    if (!T.remote) {
      const r = await fetch(path, { headers: { Authorization: `Bearer ${token.get() || ''}` } });
      if (r.status === 401) { unauthorized(); throw new Error('signed out'); }
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || `the server answered ${r.status}`);
      return r.blob();
    }
    const parts = [];
    let next = null, type = 'application/octet-stream';
    do {
      const r = await T.fetchApi('GET', `${path}${path.includes('?') ? '&' : '?'}${next ? `range=${next}` : ''}`);
      if (r.status !== 200 && r.status !== 206) throw new Error(r.json?.error || `the Mac answered ${r.status}`);
      const bin = atob(r.json.data || '');
      parts.push(Uint8Array.from(bin, c => c.charCodeAt(0)));
      type = r.json.mime || type;
      next = r.json.next || null;
    } while (next);
    return new Blob(parts, { type });
  }

  function attachRow(list) {
    const row = el('div', 'attach');
    for (const a of list) {
      if (a.kind === 'image') {
        const b = button('att-img', null, () => openViewer(a));
        b.setAttribute('aria-label', `Open ${a.name}`);
        const img = el('img');
        img.alt = a.name;
        img.loading = 'lazy';
        blobUrl(`/api/file/${a.id}`).then(u => { img.src = u; }).catch(() => { b.replaceChildren(a.name); });
        b.append(img);
        row.append(b);
        continue;
      }
      const label = a.kind === 'link' ? `${a.name}${a.isDir ? '/' : ''}` : a.name;
      const what = a.kind === 'link' ? (a.isDir ? 'live folder' : 'live file') : a.kind === 'report' ? 'report' : a.kind === 'csv' ? 'table' : a.kind === 'pdf' ? 'PDF' : sizeOf(a.size);
      const chip = button('att-chip', null, () => openViewer(a));
      chip.append(icon(fileIcon(a.kind === 'link' ? { ...a, kind: kindFor(a.name) } : a)), el('b', null, label), el('span', null, what));
      row.append(chip);
    }
    return row;
  }

  // A poll: each choice with its count, tappable while it's open. The person's own choices are marked.
  function pollCard(p) {
    const box = el('div', 'msg-text poll');
    box.append(el('p', 'poll-q', p.question || 'Which of these?'));
    const total = Object.values(p.votes || {}).reduce((n, v) => n + v.length, 0);
    const mine = p.options.filter(o => (p.votes?.[o] || []).includes('person'));
    for (const o of p.options) {
      const n = (p.votes?.[o] || []).length;
      const pick = mine.includes(o);
      const b = button(`poll-opt${pick ? ' picked' : ''}`, null, () => {
        const next = !p.multi ? [o] : pick ? mine.filter(x => x !== o) : [...mine, o];
        if (next.length) post('/api/vote', { poll: p.id, options: next.join('\n') }, `poll-${p.id}`);
      });
      b.disabled = p.closed || !canTalk() || busy.has(`poll-${p.id}`);
      const bar = el('span', 'poll-bar');
      bar.style.width = `${total ? Math.round((n / total) * 100) : 0}%`;
      b.append(bar, el('span', 'poll-label', o), el('span', 'poll-n', String(n)));
      box.append(b);
    }
    box.append(el('span', 'msg-meta after', `${p.closed ? 'Closed. ' : ''}${plural(total, 'vote')}${p.multi ? ', pick any' : ''}${!canTalk() && !p.closed ? '. Vote from your Mac, or a phone paired with --allow-talk.' : ''}`));
    return box;
  }

  // The viewer: an image, a PDF in the browser's own viewer, a CSV as a table, a report as
  // rendered markdown, a live folder to browse. Everything is built as elements, never HTML.
  let viewing = null;
  function openViewer(a, rel = '') {
    viewing = { a, rel };
    const d = $('viewer');
    const title = el('h2', 'sheet-title', rel ? `${a.name}/${rel}` : a.name);
    title.id = 'viewer-title';
    const body = el('div', 'viewer-body', 'Loading...');
    const close = button('sheet-x', 'Close', () => d.close());
    d.replaceChildren(title, body, close);
    if (!d.open) d.showModal();
    const shown = x => { if (viewing?.a === a && viewing.rel === rel) body.replaceChildren(...[x].flat()); };
    const fail = e => shown(el('p', 'sheet-note', `Couldn't open it: ${e.message}`));
    if (a.kind === 'link') {
      const at = `/api/link/${a.id}${rel ? `?path=${encodeURIComponent(rel)}` : ''}`;
      if (!rel && !a.isDir) return showFile(at, { kind: kindFor(a.name), name: a.name }, shown).catch(fail);
      return get(at).then(dir => shown(listingOf(a, dir))).catch(fail);
    }
    showFile(`/api/file/${a.id}`, a, shown).catch(fail);
  }
  const kindFor = name => (/\.(png|jpe?g|gif|webp|heic|heif|bmp|svg)$/i.test(name) ? 'image' : /\.pdf$/i.test(name) ? 'pdf' : /\.(csv|tsv)$/i.test(name) ? 'csv' : /\.(md|markdown)$/i.test(name) ? 'report' : 'file');

  const fileIcon = f => (f.isDir ? 'folder' : { image: 'image', csv: 'table' }[f.kind] || 'file');

  function listingOf(a, dir) {
    const out = [];
    if (dir.path) {
      const up = dir.path.split('/').slice(0, -1).join('/');
      out.push(button('linkish', `Up to ${up || a.name}`, () => openViewer(a, up)));
    }
    const ul = el('ul', 'listing');
    for (const e of dir.entries) {
      const li = el('li');
      const b = button('linkish', `${e.name}${e.isDir ? '/' : ''}`, () => (e.isDir ? openViewer(a, e.path) : openEntry(a, e)));
      b.prepend(icon(fileIcon({ isDir: e.isDir, kind: kindFor(e.name) })));
      li.append(b, el('span', 'sec-note', e.isDir ? 'folder' : `${sizeOf(e.size)}, ${ago(Date.now() - e.mtime)}`));
      ul.append(li);
    }
    if (!dir.entries.length) ul.append(el('li', 'sec-note', 'Empty.'));
    out.push(ul);
    if (dir.more) out.push(el('p', 'sheet-note', 'Only the first 2,000 are listed.'));
    out.push(el('p', 'sheet-note', `Live from ${dir.root}${dir.path ? `/${dir.path}` : ''} on the Mac.`));
    return out;
  }
  function openEntry(a, e) {
    viewing = { a, rel: e.path };
    const d = $('viewer');
    const body = el('div', 'viewer-body', 'Loading...');
    const title = el('h2', 'sheet-title', e.name);
    title.id = 'viewer-title';
    const up = e.path.split('/').slice(0, -1).join('/');
    d.replaceChildren(title, button('linkish', `Back to ${up || a.name}`, () => openViewer(a, up)), body, button('sheet-x', 'Close', () => d.close()));
    const shown = x => { if (viewing?.a === a && viewing.rel === e.path) body.replaceChildren(...[x].flat()); };
    showFile(`/api/link/${a.id}?path=${encodeURIComponent(e.path)}`, { kind: e.kind, name: e.name }, shown).catch(err => shown(el('p', 'sheet-note', `Couldn't open it: ${err.message}`)));
  }

  async function showFile(path, a, shown) {
    const { blob, url } = await blobOf(path);
    const save = el('a', 'linkish', 'Download');
    save.href = url;
    save.download = a.name;
    if (a.kind === 'image') { const img = el('img', 'viewer-img'); img.src = url; img.alt = a.name; return shown([img, save]); }
    if (a.kind === 'pdf') {
      const f = el('iframe', 'viewer-pdf');
      f.src = url;
      f.title = a.name;
      const tab = el('a', 'linkish', 'Open in a new tab');
      tab.href = url; tab.target = '_blank'; tab.rel = 'noopener';
      return shown([f, tab, ' ', save]);
    }
    const text = await blob.text();
    if (a.kind === 'csv') return shown([csvTable(text, /\.tsv$/i.test(a.name) ? '\t' : ','), save]);
    if (a.kind === 'report') return shown([markdown(text), save]);
    if (/^[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]*$/.test(text.slice(0, 2000))) return shown([el('pre', 'viewer-text', text.slice(0, 200000)), save]);
    return shown([el('p', 'sheet-note', 'This kind of file has no preview here.'), save]);
  }

  // RFC 4180 CSV: quoted fields, doubled quotes, line breaks inside quotes. The first row is the header.
  const CSV_ROWS = 500;
  function csvTable(text, sep) {
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length && rows.length <= CSV_ROWS; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
      if (c === '"') q = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    const wrap = el('div', 'viewer-table');
    const table = el('table', 'csv');
    const [head, ...rest] = rows;
    const tr = el('tr');
    for (const h of head || []) tr.append(el('th', null, h));
    const thead = el('thead'); thead.append(tr);
    const tbody = el('tbody');
    for (const r of rest.slice(0, CSV_ROWS)) { const x = el('tr'); for (const v of r) x.append(el('td', null, v)); tbody.append(x); }
    table.append(thead, tbody);
    wrap.append(table);
    return rows.length > CSV_ROWS ? [wrap, el('p', 'sheet-note', `The first ${CSV_ROWS} rows. Download it for the rest.`)] : wrap;
  }

  // Markdown as agents write reports: headings, paragraphs, lists, quotes, code, tables, rules,
  // and inline bold, italic, code and links (http and https only).
  function markdown(src) {
    const root = el('div', 'report');
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    let list = null, para = [];
    const flush = () => { if (para.length) { root.append(inlineMd(el('p'), para.join(' '))); para = []; } };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (/^```/.test(l)) {
        flush(); list = null;
        const code = [];
        while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
        root.append(el('pre', 'viewer-text', code.join('\n')));
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) { flush(); list = null; root.append(inlineMd(el(`h${Math.min(6, h[1].length + 2)}`), h[2])); continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); list = null; root.append(el('hr')); continue; }
      if (/^\|.*\|\s*$/.test(l) && /^\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
        flush(); list = null;
        const cells = x => x.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
        const table = el('table', 'csv');
        const tr = el('tr');
        for (const c of cells(l)) tr.append(inlineMd(el('th'), c));
        table.append(tr);
        i++;
        while (i + 1 < lines.length && /^\|.*\|\s*$/.test(lines[i + 1])) { const r = el('tr'); for (const c of cells(lines[++i])) r.append(inlineMd(el('td'), c)); table.append(r); }
        const w = el('div', 'viewer-table'); w.append(table); root.append(w);
        continue;
      }
      const li = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(l);
      if (li) {
        flush();
        const tag = /\d/.test(li[1]) ? 'ol' : 'ul';
        if (!list || list.tagName.toLowerCase() !== tag) { list = el(tag); root.append(list); }
        list.append(inlineMd(el('li'), li[2]));
        continue;
      }
      if (/^>\s?/.test(l)) { flush(); list = null; root.append(inlineMd(el('blockquote'), l.replace(/^>\s?/, ''))); continue; }
      if (!l.trim()) { flush(); list = null; continue; }
      list = null;
      para.push(l.trim());
    }
    flush();
    return root;
  }
  function inlineMd(node, text) {
    const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*|_[^_]+_)|(\[[^\]]+\]\((https?:\/\/[^\s)]+)\))/g;
    let at = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > at) node.append(text.slice(at, m.index));
      if (m[1]) node.append(el('code', null, m[1].slice(1, -1)));
      else if (m[2]) node.append(el('strong', null, m[2].slice(2, -2)));
      else if (m[3]) node.append(el('em', null, m[3].slice(1, -1)));
      else { const a = el('a', null, m[4].slice(1, m[4].indexOf(']'))); a.href = m[5]; a.target = '_blank'; a.rel = 'noopener noreferrer'; node.append(a); }
      at = re.lastIndex;
    }
    if (at < text.length) node.append(text.slice(at));
    return node;
  }

  function message(m, th, reach, receipt) {
    const mine = m.from === 'person';
    const li = el('li', `msg ${mine ? 'me' : 'them'}${m.kind === 'decided' ? ' sys' : ''}`);
    const meta = el('span', 'msg-meta', `${mine ? personName(m) : nameOfThread(th.to)}, ${ago(data.now - m.at)}`);
    let text = m.text;
    if (m.kind === 'question') text = `Asked: ${m.text}`;
    if (m.kind === 'decided') text = m.rule ? `Asked: ${m.text} Your rule ${m.rule} answered ${m.answer}.` : `Decided it themselves: ${m.text} ${m.answer ? `Chose ${m.answer}.` : ''}`;
    if (m.kind === 'answer') text = `Answered: ${m.text}`;
    // An open question is asked in its card above the conversations: here it's one line.
    if (m.kind === 'question' && m.state === 'open' && side.questions?.questions.some(x => x.id === m.questionId && x.state === 'open')) {
      li.append(el('span', 'msg-meta late', `${nameOfThread(th.to)} asked you something, ${ago(data.now - m.at)}. Waiting on your answer, above.`));
      return li;
    }
    if (m.badge && m.badge !== 'fyi') meta.append(' ', el('span', `badge b-${m.badge}`, BADGE[m.badge] || m.badge));
    if (m.poll) { li.append(meta, pollCard(m.poll)); return li; }
    li.append(meta, m.summary != null && m.body ? folded(m.summary, m.body) : el('p', 'msg-text', text));
    if (m.attachments?.length) li.append(attachRow(m.attachments));
    if (m.kind === 'question' && m.state === 'open' && m.questionId != null && canTalk()) {
      const row = el('div', 'ask-opts');
      for (const o of m.options || []) row.append(button(`btn${o === m.recommend ? ' primary' : ''}`, o === m.recommend ? `${o} (recommended)` : o, () => post(`/api/questions/${m.questionId}/answer`, { text: o }, `q-${m.questionId}`)));
      row.append(button('btn quiet', 'Not now', () => post(`/api/questions/${m.questionId}/dismiss`, {}, `q-${m.questionId}`)));
      li.append(row);
    }
    if (mine && m.kind === 'message') li.append(el('span', `msg-meta after${m.state === 'queued' ? ' late' : ''}`, delivered(m, reach, receipt)));
    return li;
  }

  // ---- Scheduled runs (dibs later) -----------------------------------------

  function later() {
    const box = $('v-later');
    const jobs = side.later;
    if (!jobs) return box.replaceChildren(loading('Loading runs for later'));
    const active = jobs.filter(j => ['scheduled', 'waiting', 'running'].includes(j.state));
    const ended = jobs.filter(j => !active.includes(j)).sort((a, b) => (b.ended || 0) - (a.ended || 0)).slice(0, 40);
    $('summary').textContent = active.length
      ? `${plural(active.filter(j => j.state === 'scheduled').length, 'run')} for later, ${active.filter(j => j.state !== 'scheduled').length} started. Agents set these up with dibs later.`
      : 'Nothing for later. Agents set runs up with dibs later <resource> --at 02:00 -- <command>.';
    const rank = { running: 0, waiting: 1, scheduled: 2 };
    active.sort((a, b) => rank[a.state] - rank[b.state] || (a.at ?? Infinity) - (b.at ?? Infinity));
    const row = j => {
      const r = el('div', 'lrow still lat');
      const main = el('span', 'l-main');
      main.append(el('span', `pill ${j.state === 'done' ? (j.code === 0 ? 'doing' : 'blocked') : j.state === 'scheduled' ? 'done' : 'late'}`, j.state === 'done' ? `exit ${j.code}` : j.state), ' ', el('b', null, j.who), ` ${j.purpose || j.cmd}`);
      main.title = `${j.id}: ${j.cmd}`;
      const sideText = el('span', 'l-side', `${j.res.join(', ')}, ${j.state === 'scheduled' ? j.when || (j.after ? 'after another job' : '') : j.ended ? `ended ${ago(data.now - j.ended)}` : j.fired ? `started ${ago(data.now - j.fired)}` : ''}`);
      r.append(main, sideText);
      if (active.includes(j) && canAct()) {
        const key = `later-${j.id}`;
        const b = button(`btn small ${confirmLater === j.id ? 'primary' : 'danger'}`, confirmLater === j.id ? 'Yes, cancel' : 'Cancel', async () => {
          if (confirmLater !== j.id) { confirmLater = j.id; return later(); }
          confirmLater = null;
          await post(`/api/later/${j.id}/cancel`, {}, key);
        });
        b.disabled = busy.has(key);
        r.append(b);
      }
      return r;
    };
    const out = [];
    const sec = (title, rows, note) => {
      const s = el('section');
      const h = el('div', 'sec-head');
      h.append(el('h2', null, title), el('span', 'sec-note', note || ''));
      const l = el('div', 'list');
      l.append(...rows);
      s.append(h, l);
      return s;
    };
    if (active.length) out.push(sec('Coming up', active.map(row), active.some(j => j.state !== 'scheduled') ? 'A started one is stopped if you cancel it.' : ''));
    if (ended.length) out.push(sec('Ended this week', ended.map(row), `${ended.filter(j => j.code === 0).length} of ${ended.length} exited 0`));
    if (!out.length) out.push(quiet('No runs for later this week.', 'An agent schedules one with dibs later test --at 02:00 -- <command>.'));
    box.replaceChildren(...out);
  }
  let confirmLater = null;

  // ---- Environments (env:staging, account:asc: dibs env) --------------------

  // Each project's environments: who has one now, and what each turn left on it, newest first.
  function envsView() {
    const box = $('v-envs');
    const list = side.envs?.envs;
    if (!list) return box.replaceChildren(loading('Loading environments'));
    const inUse = list.filter(e => e.using.length).length;
    $('summary').textContent = list.length
      ? `${plural(list.length, 'environment')}${inUse ? `, ${inUse} in use now` : ''}. Agents lease one with dibs run env:staging and say what they left there.`
      : 'No environments yet. A project names them in .dibs.json, and agents lease one with dibs run env:staging -- <command>.';
    const turn = x => {
      const r = el('div', 'lrow still lat');
      const main = el('span', 'l-main');
      const failed = x.kind === 'run' && (x.how === 'lost' || x.how === 'requeued' || (x.code != null && x.code !== 0));
      main.append(el('span', `pill ${failed ? 'blocked' : 'done'}`, x.kind === 'note' ? 'note' : x.kind === 'hold' ? 'held' : x.code != null ? `exit ${x.code}` : x.how), ' ', el('b', null, x.who), ` ${x.left || '(no note)'}`);
      main.title = [x.cmd, x.head && `from ${x.head}`, x.purpose].filter(Boolean).join('\n');
      r.append(main, el('span', 'l-side', `${x.head ? `${x.head}, ` : ''}${ago(data.now - x.at)}`));
      return r;
    };
    const out = [];
    for (const e of list) {
      const s = el('section');
      const h = el('div', 'sec-head');
      const now = e.using.map(l => `${l.kind === 'hold' ? 'held' : 'in use'} by ${l.who}${l.purpose ? `: ${l.purpose}` : ''}`).join('; ');
      h.append(el('h2', null, `${e.name} in ${e.project}`), el('span', 'sec-note', [now || 'free', e.oneWay ? 'needs your yes' : '', e.about || ''].filter(Boolean).join(' · ')));
      const l = el('div', 'list');
      l.append(...(e.log.length ? e.log.map(turn) : [quiet('Nothing written down yet.', `The next agent to lease it says what it left: dibs env ${e.name} left "..."`)]));
      s.append(h, l);
      out.push(s);
    }
    if (!out.length) out.push(quiet('No environments yet.', 'Name them in a project\'s .dibs.json: {"envs": {"staging": {}, "prod": {"oneWay": "deploys reach users"}}}'));
    box.replaceChildren(...out);
  }

  // ---- Charts: hand-drawn SVG, sized to the box they fill -------------------

  const NS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs = {}, text) {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text != null) e.textContent = text;
    return e;
  }
  const widthOf = box => Math.max(280, Math.floor(box.clientWidth || $('v-' + view).clientWidth || 600));
  // Round numbers for an axis: 1, 2 or 5 times a power of ten.
  function nice(max, n = 4) {
    const raw = max / n, p = 10 ** Math.floor(Math.log10(raw || 1));
    const step = [1, 2, 5, 10].map(m => m * p).find(s => s >= raw) || p * 10;
    return { step, top: Math.max(step, Math.ceil(max / step) * step) };
  }

  // Each day's run and wait hours, stacked, across the full width.
  function dayBars(box, days) {
    const W = widthOf(box), H = 190, L = 36, B = 22, T = 8;
    const max = Math.max(1, ...days.map(d => (d.runMs + d.waitMs) / 36e5));
    const { step, top } = nice(max);
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Run and wait hours each day' });
    const y = v => T + (H - T - B) * (1 - v / top);
    for (let v = 0; v <= top; v += step) {
      s.append(svg('line', { x1: L, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'base' }));
      s.append(svg('text', { x: L - 6, y: y(v) + 4, class: 'ax end' }, `${v}h`));
    }
    const slot = (W - L) / days.length, bw = Math.max(3, Math.min(56, slot * 0.72));
    const every = Math.ceil(days.length / Math.floor((W - L) / 46));
    days.forEach((d, i) => {
      const x = L + i * slot + (slot - bw) / 2, run = d.runMs / 36e5, wait = d.waitMs / 36e5;
      const g = svg('g');
      g.append(svg('title', {}, `${new Date(d.day).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}: ${plural(d.jobs, 'job')}, ran ${span(d.runMs)}, waited ${span(d.waitMs)}${d.runs ? `, ${d.failed} of ${d.runs} runs failed` : ''}`));
      g.append(svg('rect', { x, width: bw, y: y(run), height: Math.max(0, y(0) - y(run)), class: 'f-run', rx: 2 }));
      if (wait) g.append(svg('rect', { x, width: bw, y: y(run + wait), height: Math.max(1, y(run) - y(run + wait)), class: 'f-wait', rx: 2 }));
      s.append(g);
      if (i % every === 0) s.append(svg('text', { x: x + bw / 2, y: H - 6, class: 'ax mid' }, days.length > 8 ? String(new Date(d.day).getDate()) : dayName(d.day)));
    });
    box.replaceChildren(s);
  }

  // Days down, hours across: when work ran, or when agents waited.
  function heat(box, grid, kind) {
    const W = widthOf(box), L = 64, T = 18, rows = grid.length, ch = rows > 10 ? 13 : 20, gap = 2;
    const H = T + rows * (ch + gap);
    const cw = (W - L) / 24;
    const max = Math.max(1, ...grid.flatMap(r => r[kind]));
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${kind === 'run' ? 'Running' : 'Waiting'} time by day and hour` });
    for (let h = 0; h < 24; h += cw < 22 ? 3 : 2) s.append(svg('text', { x: L + h * cw + 1, y: 11, class: 'ax' }, new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' }).replace(/\s/g, '').toLowerCase()));
    grid.forEach((r, i) => {
      const yy = T + i * (ch + gap);
      s.append(svg('text', { x: 0, y: yy + ch - 3, class: 'ax' }, dayName(r.day)));
      r[kind].forEach((v, h) => {
        const c = svg('rect', { x: L + h * cw + 1, y: yy, width: Math.max(1, cw - gap), height: ch, rx: 2, class: v ? `f-${kind}` : 'f-none' });
        if (v) c.setAttribute('fill-opacity', (0.12 + 0.88 * Math.sqrt(v / max)).toFixed(2));
        c.append(svg('title', {}, `${dayName(r.day)} ${h}:00: ${kind === 'run' ? 'ran' : 'waited'} ${span(v)}${r.jobs[h] ? `, ${plural(r.jobs[h], 'job')} started` : ''}`));
        s.append(c);
      });
    });
    box.replaceChildren(s);
  }

  // The machine over the window: load against its cores, free memory, free disk.
  function machineChart(box, series, from, to, cores) {
    const W = widthOf(box), L = 44, strip = 74, gap = 16, B = 20;
    const rows = [
      { key: 'load', label: 'Load', fmt: v => v.toFixed(0), max: Math.max(cores || 1, ...series.map(p => p.load || 0)), line: cores, lineLabel: `${cores} cores` },
      { key: 'memFree', label: 'Memory free', fmt: v => `${Math.round(v)}%`, max: 100, line: 15, lineLabel: 'dibs holds jobs' },
      { key: 'diskFree', label: 'Disk free', fmt: v => gb(v), max: Math.max(...series.map(p => p.diskFree || 0), 1), line: 5 * 1024 ** 3, lineLabel: '5 GB floor' },
    ];
    const H = rows.length * (strip + gap) + B;
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Load, memory and disk over time' });
    const x = t => L + (W - L) * ((t - from) / Math.max(1, to - from));
    rows.forEach((r, i) => {
      const top = i * (strip + gap) + 14, y = v => top + strip - 14 - (strip - 14) * Math.min(1, v / r.max);
      s.append(svg('text', { x: L, y: top - 3, class: 'ax lab' }, r.label));
      s.append(svg('line', { x1: L, x2: W, y1: y(0), y2: y(0), class: 'base' }));
      if (r.line != null && r.line < r.max * 1.01) {
        s.append(svg('line', { x1: L, x2: W, y1: y(r.line), y2: y(r.line), class: 'limit' }));
        s.append(svg('text', { x: L + 6, y: y(r.line) - 4, class: 'ax' }, r.lineLabel));
      }
      s.append(svg('text', { x: L - 6, y: y(r.max) + 8, class: 'ax end' }, r.fmt(r.max)));
      let d = '', last = null;
      for (const p of series) {
        if (p[r.key] == null) { last = null; continue; }
        // A gap of more than a few buckets is time nothing was sampled: lift the pen.
        d += `${last == null || p.at - last > (to - from) / 40 ? 'M' : 'L'}${x(p.at).toFixed(1)},${y(p[r.key]).toFixed(1)}`;
        last = p.at;
      }
      s.append(svg('path', { d, class: `ln ln-${r.key}` }));
    });
    // Under two days: clock hours. Longer: local midnights, named by day.
    if (to - from <= 2 * 864e5) {
      const step = [36e5, 2 * 36e5, 3 * 36e5, 6 * 36e5].find(st => (W - L) / ((to - from) / st) > 70) || 6 * 36e5;
      for (let t = Math.ceil(from / step) * step; t < to; t += step) s.append(svg('text', { x: x(t), y: H - 4, class: 'ax mid' }, clock(t)));
    } else {
      const every = Math.ceil(((to - from) / 864e5) / Math.max(1, Math.floor((W - L) / 64)));
      let i = 0;
      for (let d = new Date(from).setHours(24, 0, 0, 0); d < to; d = new Date(d).setDate(new Date(d).getDate() + 1), i++) {
        if (i % every) continue;
        s.append(svg('line', { x1: x(d), x2: x(d), y1: 8, y2: H - B, class: 'grid' }));
        s.append(svg('text', { x: x(d), y: H - 4, class: 'ax mid' }, dayName(d)));
      }
    }
    box.replaceChildren(s);
  }

  // A tiny 24-hour strip: how busy a resource is at each hour of the day.
  function hourStrip(hours) {
    const W = 120, H = 18, bw = W / 24;
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'strip', role: 'img', 'aria-label': 'In use by hour of day' });
    const max = Math.max(0.05, ...hours);
    hours.forEach((v, h) => {
      const hh = Math.max(1, (H - 2) * (v / max));
      const r = svg('rect', { x: h * bw + 0.5, y: H - hh, width: bw - 1, height: hh, class: v ? 'f-run' : 'f-none' });
      r.append(svg('title', {}, `${h}:00: in use ${pct(v)} of the time`));
      s.append(r);
    });
    return s;
  }
  // Run and wait time side by side, on a shared scale.
  function runWait(run, wait, max) {
    const W = 110, H = 10;
    // Stretched, not scaled, when a phone narrows it (app.css).
    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'strip', 'aria-hidden': 'true' });
    const rw = W * run / max, ww = W * wait / max;
    s.append(svg('rect', { x: 0, y: 1, width: Math.max(run ? 1 : 0, rw), height: H - 2, rx: 2, class: 'f-run' }));
    s.append(svg('rect', { x: rw + (wait ? 1 : 0), y: 1, width: Math.max(wait ? 1 : 0, ww), height: H - 2, rx: 2, class: 'f-wait' }));
    return s;
  }
  // Horizontal bars, labelled, for a short ranked list.
  function bars(items, fmt, cls = 'f-run') {
    const box = el('div', 'hbars');
    const max = Math.max(1, ...items.map(x => x.value));
    for (const x of items) {
      const r = el('div', 'hbar');
      const track = el('span', 'hbar-track');
      const fill = el('i', cls);
      fill.style.width = `${Math.max(1, 100 * x.value / max)}%`;
      track.append(fill);
      const name = el('span', 'hbar-name', x.name);
      name.title = x.name;
      r.append(name, track, el('span', 'hbar-val', fmt(x)));
      box.append(r);
    }
    return box;
  }

  function spanPicker(cur, onPick) {
    const seg = el('div', 'seg');
    for (const [v, label] of [['1d', 'Past day'], ['7d', 'Past week'], ['30d', 'Past 30 days']]) {
      const b = button('seg-btn', label, () => onPick(v));
      b.setAttribute('aria-pressed', String(v === cur));
      seg.append(b);
    }
    return seg;
  }
  function section(title, note, ...body) {
    const s = el('section');
    const h = el('div', 'sec-head');
    h.append(el('h2', null, title));
    if (note) h.append(typeof note === 'string' ? el('span', 'sec-note', note) : note);
    s.append(h, ...body);
    return s;
  }
  function table(cols, rows, onRow) {
    const wrap = el('div', 'tbl-wrap');
    const t = el('table', 'tbl');
    const hr = el('tr');
    for (const c of cols) { const th = el('th', c.num ? 'num' : '', c.label); th.scope = 'col'; hr.append(th); }
    t.append(el('thead'));
    t.firstChild.append(hr);
    const tb = el('tbody');
    for (const r of rows) {
      const tr = el('tr', onRow ? 'pick' : '');
      cols.forEach((c, i) => {
        const v = c.get(r);
        const td = el(i ? 'td' : 'th', c.num ? 'num' : '');
        if (!i) td.scope = 'row';
        if (v instanceof Node) td.append(v); else td.textContent = v ?? '-';
        tr.append(td);
      });
      if (onRow) { tr.tabIndex = 0; tr.setAttribute('role', 'button'); tr.addEventListener('click', () => onRow(r)); tr.addEventListener('keydown', e => { if (e.key === 'Enter') onRow(r); }); }
      tb.append(tr);
    }
    t.append(tb);
    wrap.append(t);
    return wrap;
  }

  // ---- Stats ---------------------------------------------------------------

  function stats() {
    const box = $('v-stats');
    const s = side.stats;
    const head = el('div', 'view-tools');
    head.append(spanPicker(statsSpan, v => { statsSpan = v; stats(); refresh(); }));
    if (chosen) head.append(button('btn quiet small', 'Everyone', () => go('stats', '')));
    if (!s || s.agent !== (chosen || null)) { box.replaceChildren(head, loading('Counting')); return; }
    const t = s.totals;
    $('summary').replaceChildren(statsLead(s));
    const out = [head];
    if (!t.jobs && !t.posts) { box.replaceChildren(head, el('p', 'empty', `${chosen || 'Nobody'} ran anything through dibs in this period.`)); return; }

    const trend = el('div', 'chart-box');
    const legend = el('span', 'legend');
    legend.append(el('i', 'key f-run'), 'running', el('i', 'key f-wait'), 'waiting');
    out.push(section('Every day', legend, trend));
    const heatBox = el('div', 'chart-box');
    const pick = el('div', 'seg small');
    for (const [k, label] of [['run', 'Running'], ['wait', 'Waiting']]) {
      const b = button('seg-btn', label, () => { heatKind = k; stats(); });
      b.setAttribute('aria-pressed', String(heatKind === k));
      pick.append(b);
    }
    out.push(section('By hour', pick, heatBox));

    if (!chosen && s.agents.length) {
      const max = Math.max(1, ...s.agents.map(a => a.runMs + a.waitMs));
      out.push(section('Agents', `${press()} one for its own numbers`, table([
        { label: 'Agent', get: a => a.who },
        { label: 'Jobs', num: true, get: a => a.jobs.toLocaleString() },
        { label: 'Ran / waited', get: a => { const f = el('span', 'rw'); f.append(runWait(a.runMs, a.waitMs, max), `${span(a.runMs)} / ${span(a.waitMs)}`); return f; } },
        { label: 'Had to wait', num: true, get: a => (a.waited ? `${plural(a.waited, 'time')}, usually ${span(a.feltMedian)}` : 'never') },
        { label: 'Waited longer than ran', num: true, get: a => pct(a.waitedLongerShare) },
        { label: 'Failed', num: true, get: a => (a.runs ? `${pct(a.failRate)} of ${a.runs}` : '-') },
        { label: 'ETAs met', num: true, get: a => (a.eta.finished ? `${a.eta.onTime} of ${a.eta.finished}` : '-') },
        { label: 'Posts', num: true, get: a => a.posts || '-' },
      ], s.agents, a => go('stats', a.who))));
    }
    if (chosen && s.agents[0]) out.push(...agentDetail(s.agents[0]));

    if (s.resources.length) {
      out.push(section('Resources', 'In use: share of the window something held it', table([
        { label: 'Resource', get: r => resName(r.res) },
        { label: 'Jobs', num: true, get: r => r.jobs.toLocaleString() },
        { label: 'In use', num: true, get: r => `${span(r.busyMs)}, ${pct(r.utilization)}` },
        { label: 'By hour of day', get: r => hourStrip(r.hours) },
        { label: 'Had to wait', num: true, get: r => (r.waited ? `${r.waited.toLocaleString()}x, usually ${span(r.feltMedian)}` : 'never') },
        { label: '1 in 10 over', num: true, get: r => span(r.p90Wait) },
        { label: 'Held back by', get: r => (r.heldBy[0] ? `${r.heldBy[0].label} (${span(r.heldBy[0].ms)})` : '-') },
        { label: 'Gave up', num: true, get: r => r.gaveUp || '-' },
      ], s.resources)));
    }
    if (t.heldBy.length) out.push(section('What held jobs back', 'Time jobs waited, by the rule that held them', bars(t.heldBy.slice(0, 8).map(h => ({ name: h.label, value: h.ms, h })), x => `${span(x.value)}, ${plural(x.h.jobs, 'job')}`, 'f-wait')));

    const m = s.machine, mBox = el('div', 'chart-box');
    out.push(section('The machine', machineNote(m), mBox));
    if (m.overrides.length) out.push(section('Overrides and setting changes', `${m.overrides.length} in this window, by whoever made them`, changeList(m.overrides)));
    box.replaceChildren(...out);
    dayBars(trend, s.days);
    heat(heatBox, s.grid, heatKind);
    if (m.series.length) machineChart(mBox, m.series, s.since, s.until, data.machine.cores); else mBox.replaceChildren(el('p', 'empty', 'Nothing measured in this window.'));
  }

  // The few sentences on top: only what the numbers carry.
  function statsLead(s) {
    const t = s.totals, f = document.createDocumentFragment();
    const who = s.agent || `${plural(t.agents, 'agent')}`;
    f.append(`${who} ran ${plural(t.jobs, 'job')} for ${span(t.runMs)} and waited ${span(t.waitMs)} for turns. `);
    if (t.waitedLongerShare != null) f.append(`${pct(t.waitedLongerShare)} waited longer than they ran. `);
    if (t.runs) f.append(`${pct(t.failRate)} of runs failed${t.stopped ? `, ${t.stopped} were stopped` : ''}. `);
    if (t.gaveUp) f.append(`${plural(t.gaveUp, 'request')} gave up waiting. `);
    if (t.eta.finished) f.append(`${t.eta.onTime} of ${plural(t.eta.finished, 'task')} finished by their ETA${t.eta.medianLate > 0 ? `; the late ones ran ${span(t.eta.medianLate)} over` : ''}.`);
    return f;
  }
  function machineNote(m) {
    const parts = [];
    if (m.loadHigh) parts.push(`load peaked at ${m.loadHigh.load.toFixed(0)} around ${dayName(m.loadHigh.at)} ${clock(m.loadHigh.at)}`);
    if (m.memLow?.memFree != null) parts.push(`memory got down to ${Math.round(m.memLow.memFree)}% free`);
    parts.push(`${plural(m.pauses, 'pause')} (${m.ownerPauses} by hand, ${m.dibsPauses} by dibs for memory or urgent work)`);
    return parts.join('; ');
  }
  function agentDetail(a) {
    const out = [];
    const facts = el('p', 'prose');
    facts.append(a.waited ? `${plural(a.waited, 'job')} of ${a.jobs} had to wait, usually ${span(a.feltMedian)}; 1 in 10 jobs waited over ${span(a.p90Wait)}. ` : 'None of its jobs had to wait. ');
    if (a.peakMem) facts.append(`Its biggest run used ${gb(a.peakMem)} of memory. `);
    if (a.blockedMs) facts.append(`It was blocked for ${span(a.blockedMs)}${a.blockedNow ? ' and still is' : ''}. `);
    if (a.gaveUp) facts.append(`${plural(a.gaveUp, 'request')} gave up waiting. `);
    if (a.posts) facts.append(`${plural(a.posts, 'progress post')}, ${plural(a.tasksDone, 'task')} done.`);
    out.push(facts);
    if (a.resources.length) out.push(section('Where its time went', null, bars(a.resources.map(r => ({ name: r.name, value: r.ms, r })), x => `${span(x.value)}, ${plural(x.r.n, 'job')}`)));
    const codes = Object.entries(a.codes).sort((x, y) => y[1] - x[1]);
    if (codes.length) {
      const total = codes.reduce((n, [, c]) => n + c, 0);
      const bar = el('div', 'codes');
      const keys = el('div', 'codes-keys');
      for (const [code, n] of codes) {
        const kind = code === '0' ? 'ok' : ['130', '137', '143'].includes(code) ? 'stop' : code === 'none' ? 'stop' : 'bad';
        const seg = el('i', `code-${kind}`);
        seg.style.flexGrow = String(n);
        seg.title = `exit ${code}: ${n}`;
        bar.append(seg);
        const k = el('span', 'code-key');
        k.append(el('i', `key code-${kind}`), `${code === 'none' ? 'no code' : `exit ${code}`} ${n} (${Math.round(100 * n / total)}%)`);
        keys.append(k);
      }
      out.push(section('How its runs ended', `${a.failed} failed, ${a.stopped} stopped by a signal`, bar, keys));
    }
    if (a.commands.length) out.push(section('Top commands', 'From the run log, with time spent', bars(a.commands.map(c => ({ name: c.name, value: c.ms, c })), x => `${x.c.n}x, ${span(x.value)}`)));
    if (a.heldBy.length) out.push(section('What held it back', null, bars(a.heldBy.slice(0, 6).map(h => ({ name: h.label, value: h.ms, h })), x => span(x.value), 'f-wait')));
    return out;
  }
  function changeList(list) {
    const box = el('div', 'list');
    for (const e of list) {
      const r = el('div', 'lrow still');
      const main = el('span', 'l-main');
      const what = { boost: `set #${e.id} to ${e.prio}`, pause: `paused #${e.id}`, resume: `resumed #${e.id}`, stop: `stopped #${e.id}`, cap: `capped ${e.who || 'an agent'} at ${e.prio}`, tell: `messaged ${e.to}`, answer: 'answered a question', dismiss: 'dismissed a question',
        decided: e.rule ? `answered #${e.question} ${e.answer}` : `decided #${e.question}: ${e.answer}`, rule: `added rule ${e.rule}: ${e.says}`, 'rule removed': `removed rule ${e.rule}: ${e.says}`,
        attention: e.attention == null ? 'lifted the notification cap' : `capped notifications at ${e.attention} an hour` }[e.act] || e.act;
      main.append(el('b', null, e.by || 'the person'), ` ${what}${e.who && e.act !== 'cap' ? ` (${e.who}'s)` : ''}${e.reason ? `: ${e.reason}` : ''}`);
      r.append(main, el('span', 'l-side', ago(data.now - e.at)));
      box.append(r);
    }
    return box;
  }

  // ---- History (dibs history) ------------------------------------------------

  function pastView() {
    const box = $('v-history');
    const h = side.history;
    const head = el('div', 'view-tools');
    head.append(spanPicker(histSpan, v => { histSpan = v; pastView(); refresh(); }));
    if (!h || h.since !== histSpan) { box.replaceChildren(head, loading('Reading the history')); return; }
    $('summary').textContent = h.lines.join(' ');
    const out = [head];
    // One row for every file lease together, as the Mac app's schedule shows them.
    const files = Object.entries(h.resources).filter(([k]) => k.startsWith('files:')).map(([, r]) => r);
    const res = Object.entries(h.resources).filter(([k]) => !k.startsWith('files:'));
    if (files.length) res.push(['file leases', { busyMs: files.reduce((n, r) => n + r.busyMs, 0), waits: files.reduce((n, r) => n + r.waits, 0), waitMs: files.reduce((n, r) => n + r.waitMs, 0),
      p50WaitMs: null, p90WaitMs: null, peakQueue: Math.max(...files.map(r => r.peakQueue)), timeouts: files.reduce((n, r) => n + r.timeouts, 0), mostly: null }]);
    res.sort((a, b) => b[1].waitMs - a[1].waitMs || b[1].busyMs - a[1].busyMs);
    if (res.length) {
      const hour = x => (x ? `${new Date(2000, 0, 1, x[0]).toLocaleTimeString([], { hour: 'numeric' })} to ${new Date(2000, 0, 1, (x[0] + x[1]) % 24).toLocaleTimeString([], { hour: 'numeric' })}` : '-');
      out.push(section('By resource', null, table([
        { label: 'Resource', get: ([k]) => (k === 'file leases' ? 'File locks' : resName(k)) },
        { label: 'In use', num: true, get: ([, r]) => span(r.busyMs) },
        { label: 'Waits', num: true, get: ([, r]) => r.waits },
        { label: 'Waited', num: true, get: ([, r]) => span(r.waitMs) },
        { label: 'Usual / long wait', num: true, get: ([, r]) => (r.waits && r.p50WaitMs != null ? `${span(r.p50WaitMs)} / ${span(r.p90WaitMs)}` : '-') },
        { label: 'Longest queue', num: true, get: ([, r]) => r.peakQueue },
        { label: 'Gave up', num: true, get: ([, r]) => r.timeouts || '-' },
        { label: 'Waits mostly', get: ([, r]) => hour(r.mostly) },
      ], res.slice(0, 30))));
    }
    // When agents waited: the most waiting at once in each hour, days down.
    const days = new Map();
    for (const x of h.hourly) {
      const d = new Date(x.hour); d.setHours(0, 0, 0, 0);
      const row = days.get(+d) || { day: +d, wait: new Array(24).fill(0), run: new Array(24).fill(0), jobs: new Array(24).fill(0) };
      row.wait[new Date(x.hour).getHours()] = x.waiting;
      row.run[new Date(x.hour).getHours()] = x.held;
      days.set(+d, row);
    }
    const heatBox = el('div', 'chart-box');
    out.push(section('When agents waited', 'Darker: more agents waiting at once', heatBox));
    // The app's "Each agent": time spent using something, and time spent waiting for it.
    const ags = Object.entries(h.agents || {}).filter(([, a]) => a.holdMs || a.waitMs).sort((a, b) => b[1].waitMs + b[1].holdMs - a[1].waitMs - a[1].holdMs).slice(0, 20);
    if (ags.length) {
      const max = Math.max(1, ...ags.map(([, a]) => a.holdMs + a.waitMs));
      const list = el('div', 'hbars');
      for (const [who, a] of ags) {
        const r = el('div', 'hbar');
        const name = el('span', 'hbar-name', who);
        name.title = who;
        const track = el('span', 'hbar-track rw-track');
        for (const [ms, cls] of [[a.holdMs, 'f-run'], [a.waitMs, 'f-wait']]) { const i = el('i', cls); i.style.width = `${100 * ms / max}%`; track.append(i); }
        r.append(name, track, el('span', 'hbar-val', `${span(a.holdMs)} / ${span(a.waitMs)}`));
        list.append(r);
      }
      const legend = el('span', 'legend');
      legend.append(el('i', 'key f-run'), 'using', el('i', 'key f-wait'), 'waiting');
      out.push(section('By agent', legend, list));
    }
    if (h.changes.length) out.push(section('What was changed by hand', 'Agents may do anything you can; this names who did what', changeList(h.changes)));
    const log = el('ol', 'log');
    for (const e of h.events.slice(0, 120)) {
      const li = el('li');
      const what = e.kind === 'start' ? `started ${e.res.join(', ')}${e.ms > 1000 ? ` after waiting ${span(e.ms)}` : ''}`
        : e.kind === 'end' ? `finished ${e.res.join(', ')} after ${span(e.ms)}${e.code != null ? `, exit ${e.code}` : ''}`
        : e.kind === 'wait' ? `began waiting for ${e.res.join(', ')}${e.rule ? ` (${e.rule})` : ''}`
        : e.kind === 'timeout' ? `gave up waiting for ${e.res.join(', ')}` : e.kind === 'left' ? `left the line for ${e.res.join(', ')}${e.why ? `: ${e.why}` : ''}`
        : `${e.kind} ${e.res.join(', ')}`;
      li.append(el('time', 'post-time', clock(e.at)), el('span', null, ''));
      li.lastChild.append(el('b', null, e.who || 'dibs'), ` ${what}`);
      log.append(li);
    }
    out.push(section('Latest', `${Math.min(120, h.events.length)} newest events`, log));
    box.replaceChildren(...out);
    heat(heatBox, [...days.values()], 'wait');
  }

  // ---- Machines: this Mac's limits, quotas, simulators and services, and the group --

  function machinesView() {
    const box = $('v-machines');
    const m = side.machines;
    if (!m) return box.replaceChildren(loading('Looking at the machines'));
    const others = (m.group?.machines || []).filter(x => x.name !== m.group.me);
    $('summary').textContent = `${m.name || 'This Mac'} runs at ${NAMES[m.pace || 'off']} speed${m.group ? `, in a group of ${others.length + 1} machines` : ', on its own'}. What dibs checks before it starts a job, and what keeps it going.`;
    const out = [];

    const mine = el('div', 'list');
    const gauge = (label, value, frac, bad, note) => {
      const r = el('div', 'lrow still gauge');
      const track = el('span', 'meter-track wide');
      const fill = el('i', bad ? 'bad' : '');
      fill.style.width = `${Math.max(2, Math.min(100, frac * 100))}%`;
      track.append(fill);
      r.append(el('span', 'g-label', label), track, el('span', `l-side${bad ? ' bad' : ''}`, value));
      if (note) r.title = note;
      return r;
    };
    const mm = m.machine || {};
    if (mm.memFree != null) mine.append(gauge('Memory', `${Math.round(mm.memFree)}% free`, 1 - mm.memFree / 100, mm.memFree < 15, 'Under 15% free, dibs holds new jobs'));
    if (mm.diskFree != null) mine.append(gauge('Disk', `${gb(mm.diskFree)} free`, Math.min(1, 5 * 1024 ** 3 / Math.max(1, mm.diskFree)), mm.diskFree < 5 * 1024 ** 3, 'Under 5 GB free, nothing new starts'));
    if (mm.load != null) mine.append(gauge('Load', `${mm.load.toFixed(1)} on ${mm.cores || m.cores || '?'} cores`, (mm.load) / (m.maxLoad || mm.cores || 1), m.maxLoad != null && mm.load > m.maxLoad, m.maxLoad != null ? `Past ${m.maxLoad}, normal and lower work waits` : ''));
    const facts = el('p', 'prose', `Before starting a job, dibs checks: ${m.limits || 'nothing yet'}.`);
    out.push(section('This Mac', `${NAMES[m.pace || 'off']} speed: ${m.cores} cores and ${m.budget} for jobs`, mine, facts));
    if (m.hold) out.push(el('p', 'hold', `Nothing new starts until ${m.hold}`));

    out.push(...pairMachines(m));

    if (m.group) {
      if (m.group.error) out.push(section('Other machines', m.group.coordinator, quiet("Can't reach the coordinator.", `${m.group.error}. This Mac keeps its own queue meanwhile.`)));
      else if (!others.length) out.push(section('Other machines', m.group.coordinator, quiet('No other computer has joined yet.', 'Run dibs connect --machine here. It shows a code for the other one.')));
      else {
        out.push(section('Other machines', `Coordinator ${m.group.coordinator}`, table([
          { label: 'Machine', get: x => { const f = el('span', 'who-cell'); f.append(el('span', `dot ${machineState(x).dot}`), x.name); return f; } },
          { label: 'State', get: x => machineState(x).text },
          { label: 'Load', num: true, get: x => (x.load != null ? x.load.toFixed(1) : '-') },
          { label: 'Memory free', num: true, get: x => (x.memFree != null ? `${Math.round(x.memFree)}%` : '-') },
          { label: 'Disk free', num: true, get: x => (x.diskFree != null ? gb(x.diskFree) : '-') },
          { label: 'Jobs', num: true, get: x => (x.board ? String((x.board.held || []).length + (x.board.waiting || []).length) : '-') },
        ], others.sort((a, b) => a.name.localeCompare(b.name)))));
      }
    } else {
      out.push(section('Other machines', null, quiet('This Mac works alone.', 'To let another computer run jobs for it, run dibs connect --machine here.')));
    }

    if (m.quotas?.length) {
      out.push(section('Quotas', 'Rate limits shared by every script here', table([
        { label: 'Quota', get: x => x.name },
        { label: 'Left', num: true, get: x => (x.error ? '-' : `${Math.floor(x.left ?? 0)} of ${x.limit ?? '?'}`) },
        { label: 'Per', get: x => x.error || x.per || '-' },
      ], m.quotas)));
    }

    const pools = Object.entries(m.pool?.room || {});
    if (pools.length) {
      const list = el('div', 'list');
      for (const [res, r] of pools) {
        const row = el('div', 'lrow still');
        const main = el('span', 'l-main');
        main.append(el('b', null, res), ` ${r.inUse} in use, at most ${r.max} at once; memory fits ${r.fits} more now`);
        row.append(main, el('span', 'l-side', `${gb(r.per)} each`));
        list.append(row);
      }
      for (const d of m.pool.devices || []) {
        const row = el('div', 'lrow still');
        const main = el('span', 'l-main');
        main.append(el('span', 'mono', d.name), ` ${d.creating ? 'being made' : d.inUse ? `in use by ${d.who}` : d.lastUsed ? `idle, last used by ${d.lastWho}` : 'never used'}`);
        row.append(main, el('span', 'l-side', d.inUse && d.since ? `for ${inFor(data.now - d.since)}` : d.lastUsed ? ago(data.now - d.lastUsed) : ''));
        list.append(row);
      }
      out.push(section('Private simulators', 'sim-own: one each, booted for the job and shut down after', list));
    }

    const svc = el('div', 'list');
    for (const x of m.services || []) {
      const on = /^running/.test(x.state), off = /^not installed/.test(x.state);
      const row = el('div', 'lrow still');
      const main = el('span', 'l-main');
      main.append(el('span', `dot ${on ? 'busy' : off ? 'idle' : 'waiting'}`), ' ', el('b', null, x.name), ` ${x.what}`);
      row.append(main, el('span', 'l-side', x.state));
      svc.append(row);
    }
    out.push(section('Parts of dibs', 'dibs on starts any that stopped', svc));
    box.replaceChildren(...out);
  }

  // Pair a machine: on the coordinator, a one-time code the new machine joins with in
  // one step (dibs pair --machine, then dibs join <code> there). Never through the relay.
  let machineCode = null, kickArmed = null;
  function pairMachines(m) {
    if (T.remote) return [];
    const p = side.pairs;
    if (!p) return [];
    if (p.none) {
      const where = m.group && !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/.test(m.group.coordinator) ? `the coordinator, ${m.group.coordinator}` : null;
      return [section('Pair a machine', null, quiet(where ? `Machines join on ${where}.` : 'This Mac runs no coordinator.',
        where ? 'Open its dibs page, or run dibs pair --machine there.' : 'To let another computer run jobs for this one, run dibs connect --machine here.'))];
    }
    if (p.error) return [section('Pair a machine', null, quiet("Can't reach this Mac's coordinator.", `${p.error}. Run dibs on here to start it again.`))];
    const out = [];
    const form = el('form', 'hours');
    const name = el('input');
    name.placeholder = 'Its name (optional)';
    name.maxLength = 63;
    name.dataset.keep = 'machine-name';
    const l = el('label', null, 'Name');
    l.append(name);
    const go = el('button', 'btn primary', machineCode ? 'New code' : 'Pair a machine');
    go.type = 'submit';
    go.disabled = busy.has('pair-machine');
    form.append(l, go);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const r = await post('/api/machines/pair', { name: name.value.trim() || null }, 'pair-machine');
      if (r?.code) { machineCode = { ...r, at: Date.now() }; drawn = null; renderView(); }
    });
    const lead = el('p', 'prose', 'A one-time code. On the other computer, dibs connect <code> finds this one on the same network or through Tailscale and joins. Whoever joins can run commands on every machine in the group.');
    out.push(lead, form);
    if (machineCode && machineCode.exp > Date.now()) {
      const wrap = el('div', 'ticket-wrap code-wrap');
      const t = el('div', 'ticket code-ticket');
      const how = el('span', 'code-note');
      how.append(`On ${machineCode.name || 'the new machine'}: `, el('code', null, `dibs connect ${machineCode.code}`),
        `. Good until ${clock(machineCode.exp)}.${machineCode.urls?.length ? '' : " This coordinator listens only on this Mac for now: bring Tailscale up here, or add --at <this Mac's address>."}`);
      t.append(el('span', 'code-big', machineCode.code), el('i', 'perf'), how);
      wrap.append(t);
      out.push(wrap);
    }
    const list = el('div', 'list');
    for (const c of p.codes) {
      const r = el('div', 'lrow still');
      const main = el('span', 'l-main');
      main.append(el('b', null, `Code ${c.id}`), el('span', 'l-sub', ` ${c.name ? `for ${c.name}, ` : ''}open until ${clock(c.exp)}`));
      const key = `void-${c.id}`;
      const x = button('btn small', 'Void', () => post('/api/machines/revoke', { code: c.id }, key));
      x.disabled = busy.has(key);
      r.append(main, x);
      list.append(r);
    }
    for (const x of p.machines) {
      const r = el('div', 'lrow still');
      const main = el('span', 'l-main');
      main.append(el('span', `dot ${x.online ? 'busy' : 'idle'}`), ' ', el('b', null, x.name),
        el('span', 'l-sub', ` ${x.paired ? `joined with a code ${ago(data.now - x.paired)}` : x.joined ? `joined ${ago(data.now - x.joined)}` : `invited ${ago(data.now - x.invited)}, hasn't joined`}${x.online ? ', taking jobs' : ''}`));
      const key = `kick-${x.name}`, armed = kickArmed === x.name;
      const k = button(`btn small ${armed ? 'primary' : 'danger'}`, armed ? 'Yes, remove it' : 'Remove', async () => {
        if (!armed) { kickArmed = x.name; return renderView(); }
        kickArmed = null;
        await post('/api/machines/revoke', { name: x.name }, key);
      });
      k.disabled = busy.has(key);
      r.append(main, k);
      list.append(r);
    }
    if (p.codes.length || p.machines.length) out.push(list);
    if (kickArmed) out.push(el('p', 'sheet-note', `Removing ${kickArmed} stops its token at once. Its running jobs end for their senders, and jobs it sent are stopped.`));
    return [section('Pair a machine', 'dibs pair --machine', ...out)];
  }

  // Another machine as a person would say it, with the dot it gets.
  function machineState(x) {
    const od = x.ondemand;
    if (od?.problem) return { dot: 'blocked', text: `On-demand VM dibs can't use: ${od.problem}` };
    if (od?.cantWake && od.state === 'asleep') return { dot: 'blocked', text: `Can't wake: ${od.cantWake.why}` };
    if (od && od.state !== 'running') return { dot: 'idle', text: `On-demand VM, ${od.state}${od.state === 'asleep' ? ': a job sent there wakes it' : ''}` };
    if (x.lost) return { dot: 'blocked', text: `Not reporting for ${inFor(x.age || 0)}` };
    if (!x.board) return { dot: 'idle', text: `Runs dibs ${x.version || 'of an older version'}, which doesn't share its queues` };
    const busy = (x.board.held || []).length;
    return { dot: busy ? 'running' : 'busy', text: busy ? `${busy} running` : 'Nothing running' };
  }

  // ---- Settings --------------------------------------------------------------

  // Credentials agents use unseen (dibs secret): names, who may use them, the last use. Never a
  // value. Revoking only takes access away, so a phone that may act can do it too.
  const listOf = rows => { const l = el('div', 'list'); l.append(...rows); return l; };
  function secretRows() {
    const j = side.secrets;
    if (!j) return [loading('Loading secrets')];
    if (!j.secrets.length) return [el('p', 'prose', 'None stored. With one stored, an agent runs a command with it (dibs secret run NAME -- ...) without ever seeing it, and the first use in a session asks you.')];
    const rows = j.secrets.map(x => {
      const r = el('div', 'row');
      const last = x.last ? `last used ${ago(Date.now() - x.last.at)} by ${x.last.who}${x.last.ok ? '' : ' (refused)'}` : 'never used';
      r.append(el('b', null, x.name), el('span', 'sec-note', ` ${x.rule}; ${last}`));
      if (!remote() || data?.canAct) {
        const b = button('link', 'Revoke', async () => {
          if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = `Revoke ${x.name}? Click again`; return; }
          await post('/api/secrets/revoke', { name: x.name }, `secret-${x.name}`);
        });
        r.append(' ', b);
      }
      return r;
    });
    return [el('p', 'prose', 'Only you approve a use and loosen a secret\'s rules. Change rules with dibs secret rules NAME.'), listOf(rows)];
  }
  function settings() {
    const box = $('v-settings');
    const s = side.settings;
    $('summary').textContent = 'The same settings the Mac app and the CLI change. Each change is logged as yours.';
    $('title').textContent = 'Settings';
    if (!s) { box.replaceChildren(loading('Loading settings')); return; }
    const out = [];
    const seg = el('div', 'paces');
    // The Mac app's names and words for each pace (Speed in app/Dibs/Models/Settings.swift).
    const KNOWN = { quiet: 'Keeps the fan quiet. Fewer jobs run at once, so lines move slower.', normal: 'A few jobs at once, and more when this Mac is sitting idle.', max: "Uses the whole Mac. Lines move fastest, and you'll hear the fan." };
    for (const p of ['quiet', 'normal', 'max', 'off']) {
      const k = s.pace.paces?.[p];
      const b = button('pace', '', () => post('/api/pace', { pace: p }, 'pace'));
      b.setAttribute('aria-pressed', String((s.pace.pace || 'off') === p));
      b.disabled = busy.has('pace') || !canAct();
      b.append(el('b', null, NAMES[p]), el('span', null, p === 'off' ? 'config.json decides, with no limit on load.' : KNOWN[p]));
      const away = p === 'normal' && s.pace.away?.on ? ` With nobody at it: ${s.pace.away.cores} cores, ${s.pace.away.budget}.` : '';
      if (k) b.append(el('span', 'pace-k', `${k.cores} cores, ${k.budget} for jobs, new work waits past load ${k.maxLoad}.${away}`));
      seg.append(b);
    }
    out.push(section('Speed', s.pace.pinned?.length ? `config.json sets ${s.pace.pinned.join(' and ')}, which win over the speed` : 'How hard agents can work this Mac', seg, ...(canAct() ? [] : [el('p', 'prose sub', LOOK_ONLY)])));

    const hours = el('form', 'hours');
    const from = el('input'), to = el('input');
    for (const [i, v, label] of [[from, s.hours?.start, 'From'], [to, s.hours?.end, 'To']]) {
      i.type = 'time'; i.value = v || ''; i.required = true; i.dataset.keep = `hours-${label}`;
      const l = el('label', null, label);
      l.append(i);
      hours.append(l);
    }
    const set = el('button', 'btn primary', 'Set hours');
    set.type = 'submit';
    hours.append(set);
    if (s.hours) hours.append(button('btn', 'Clear', () => post('/api/hours', { hours: 'off' }, 'hours')));
    hours.addEventListener('submit', e => { e.preventDefault(); post('/api/hours', { hours: `${from.value}-${to.value}` }, 'hours'); });
    out.push(section('Notifications', s.attention == null ? 'No cap: your phone hears of everything that reaches you' : `At most ${s.attention} an hour`,
      el('p', 'prose', 'Past the cap, only urgent questions buzz. The rest wait for the next batch, or the recap.'), remote() && !canAct() ? el('p', 'prose sub', LOOK_ONLY) : attentionForm(s.attention)));
    out.push(section('Standing rules', s.rules?.length ? `${s.rules.length} rule${s.rules.length === 1 ? '' : 's'}` : 'None yet',
      el('p', 'prose', 'A rule answers every question an agent asks about its kind, at once, and the agent hears which rule answered. Add one in a terminal: dibs rules add --about testflight --answer yes'),
      ...ruleRows(s.rules || [])));
    out.push(section('Working hours', s.hours ? `Now ${s.hours.start} to ${s.hours.end}` : "None set: agents' questions reach you at any hour", el('p', 'prose', 'Outside these hours, questions below urgent wait for the morning.'), remote() ? el('p', 'prose sub', 'Change them on your Mac.') : hours));

    const hook = el('div', 'hookrow');
    hook.append(el('p', 'prose', s.hook.installed ? (s.hook.complete ? 'The Claude Code hook is set up: agents get your messages with their next tool call, and file leases are enforced.' : 'The hook is set up but missing some events. Update it to get all of them.') : 'The Claude Code hook isn\'t set up, so agents only see your messages when they run dibs say.'));
    const hb = button('btn', s.hook.installed ? 'Update hook' : 'Set up hook', () => post('/api/hook', {}, 'hook'));
    hb.disabled = busy.has('hook');
    if (!remote()) hook.append(hb);
    // dibs guard status, the rest of it: how heavy commands are handled, the subagent cap, which events it hears.
    const g = s.hook, details = [];
    if (g.installed) {
      details.push(`Heavy commands an agent runs outside dibs: ${g.rewrite === 'never' ? 'turned away, with the dibs run line to send instead' : g.rewrite === 'bypass' ? 'run through dibs in bypassPermissions sessions, turned away in others' : `run through dibs in "${g.rewrite}" sessions, turned away in others`}.`);
      details.push(`Subagents: ${g.subagents ? `at most ${g.subagents.slots} at once across every session` : 'no limit (agents.slots in config.json sets one)'}.`);
      if (g.matchers?.length) details.push(`It hears ${[...new Set(g.matchers.map(m => m.event))].join(', ')}.`);
    }
    out.push(section('Claude Code hook', 'dibs guard install', hook, ...details.map(t => el('p', 'prose sub', t))));

    out.push(section('Secrets', 'dibs secret set NAME', ...secretRows()));
    out.push(section('The dibs page', T.remote ? null : 'dibs pair', ...pairing()));
    out.push(section('Your dibs account', 'Sign in at app.dibs.cc/account and every browser you use opens this Mac, end to end encrypted. A new browser gets the account\'s key from here once you type the code it shows.', ...accounts()));
    box.replaceChildren(...out);
  }

  function attentionForm(n) {
    const f = el('form', 'hours');
    const i = el('input');
    i.type = 'number'; i.min = '0'; i.max = '999'; i.required = true; i.value = n ?? ''; i.dataset.keep = 'attention';
    const l = el('label', null, 'An hour');
    l.append(i);
    const set = el('button', 'btn primary', 'Set cap');
    set.type = 'submit';
    set.disabled = busy.has('attention');
    f.append(l, set);
    if (n != null) f.append(button('btn', 'No cap', () => post('/api/attention', { perHour: 'off' }, 'attention')));
    f.addEventListener('submit', e => { e.preventDefault(); post('/api/attention', { perHour: Number(i.value) }, 'attention'); });
    return f;
  }
  // Each rule, what it says, who set it and how often it answered, with a way to remove it.
  function ruleRows(rules) {
    if (!rules.length) return [];
    const box = el('div', 'list');
    for (const r of rules) {
      const row = el('div', 'lrow still');
      const main = el('span', 'l-main');
      main.append(el('b', null, r.id), ` ${r.says}`);
      const used = r.hits ? `answered ${r.hits}, last #${r.lastQuestion} ${ago(Date.now() - r.lastAt)}` : 'not used yet';
      main.append(el('span', null, `. Set by ${r.by}${r.byAgent ? ', an agent' : ''}; ${used}.${r.why ? ` ${r.why}` : ''}`));
      row.append(main);
      if (canAct()) {
        const b = button('btn', 'Remove', () => post(`/api/rules/${encodeURIComponent(r.id)}/remove`, {}, `rule-${r.id}`));
        b.disabled = busy.has(`rule-${r.id}`);
        row.append(b);
      }
      box.append(row);
    }
    return [box];
  }

  // dibs accounts, as the Mac app's Settings has them (app/Dibs/Views/AccountsCard.swift), same
  // words: browsers waiting for this Mac's account key, approved only by typing the code each
  // shows, never with one click. Only on the Mac's own page: the server refuses all of it
  // through the relay.
  let approving = null, approved = null, joinLink = null;
  const waitLeft = t => {
    const s = Math.round((t - Date.now()) / 1000);
    return s > 0 ? `Waiting ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} more. If you didn't ask from it, refuse it.` : 'Ran out. That browser can ask again.';
  };
  setInterval(() => { for (const e of document.querySelectorAll('[data-deadline]')) e.textContent = waitLeft(Number(e.dataset.deadline)); }, 1000);
  const spaced = c => c.replace(/^(\d{3})(\d{3})$/, '$1 $2');
  function accounts() {
    if (T.remote) return [el('p', 'prose', 'Approving browsers for your dibs account only works on the Mac itself (the dibs app, or dibs web at http://127.0.0.1:7421), never from a paired browser.')];
    const a = side.accounts;
    if (!a) return [loading('Loading accounts')];
    const out = [];
    if (approved) {
      const done = el('div', 'hookrow');
      done.append(el('p', 'prose', `Now type this into ${approved.label}. The browser opens your account's key only with this code, so a key that didn't come from this Mac is never used.`));
      done.append(button('btn', 'Done', () => { approved = null; drawn = null; renderView(); }));
      const wrap = el('div', 'ticket-wrap code-wrap');
      const t = el('div', 'ticket code-ticket');
      t.append(el('span', 'code-big', spaced(approved.confirm)), el('i', 'perf'), el('span', 'code-note', `For ${approved.label}.`));
      wrap.append(t);
      out.push(done, wrap);
    }
    if (a.waiting.length) {
      const box = el('div', 'list wants');
      for (const w of a.waiting) {
        const r = el('div', 'lrow still');
        const main = el('span', 'l-main');
        const left = el('span', 'l-sub', waitLeft(w.expires));
        left.dataset.deadline = w.expires;
        main.append(el('b', null, `${w.label} wants your account's key`), el('br'), left);
        const key = `refuse-${w.id}`;
        const no = button('btn small', 'Refuse', () => post('/api/accounts/refuse', { id: w.id }, key));
        no.disabled = busy.has(key);
        const yes = button('btn small primary', 'Approve\u2026', () => { approving = w.id; drawn = null; renderView(); });
        r.append(main, no, yes);
        box.append(r);
        if (approving === w.id) box.append(approveForm(w));
      }
      out.push(box);
    }
    const list = el('div', 'list');
    for (const x of a.accounts) {
      const r = el('div', 'lrow still');
      const main = el('span', 'l-main');
      const at = new Date(x.joined);
      main.append(el('b', null, `dibs account ${x.id}`), el('span', 'l-sub', ` Joined ${clock(x.joined)}, ${at.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}. Every browser signed in to it opens this Mac.`));
      const key = `leave-${x.id}`;
      const b = button('btn small', 'Remove this Mac', () => {
        if (confirm(`Take this Mac off dibs account ${x.id}? Its browsers no longer reach it, and it can't approve new ones.`)) post('/api/accounts/remove', { id: x.id }, key);
      });
      b.disabled = busy.has(key);
      r.append(main, b);
      list.append(r);
    }
    const join = el('div', 'lrow still');
    join.append(el('span', 'l-main', a.accounts.length ? 'Add this Mac to another dibs account.' : 'Add this Mac to your dibs account, so any browser you sign in with opens it.'));
    const jb = button(`btn small${a.accounts.length ? '' : ' primary'}`, 'Add this Mac', async () => {
      const r = await post('/api/accounts/join', {}, 'join-account');
      if (r?.link) { joinLink = { ...r, at: Date.now() }; window.open(r.link, '_blank', 'noreferrer'); toast('Opened dibs connect in your browser.'); drawn = null; renderView(); }
    });
    jb.disabled = busy.has('join-account');
    join.append(jb);
    list.append(join);
    out.push(list);
    if (joinLink && Date.now() - joinLink.at < 10 * 6e4) {
      const wrap = el('div', 'ticket-wrap code-wrap');
      const t = el('div', 'ticket code-ticket qr-ticket');
      const words = el('div', 'qr-text');
      words.append(el('span', 'code-note', 'Opened in your browser. Sign in to your dibs account there if it asks, and this Mac joins it.'),
        el('span', 'code-note', `Or scan it with a phone that's signed in. Good once, until ${clock(joinLink.at + 10 * 6e4)}.`));
      t.append(qrSvg(joinLink.qr), el('i', 'perf'), words);
      wrap.append(t);
      out.push(wrap);
    }
    return out;
  }
  function approveForm(w) {
    const f = el('form', 'hours approve');
    f.append(el('p', 'prose', 'Type the 6-digit code that browser shows. Only a browser showing this exact code gets your account\'s key.'));
    const code = el('input');
    code.inputMode = 'numeric';
    code.autocomplete = 'off';
    code.placeholder = '123 456';
    code.setAttribute('aria-label', 'The code the browser shows');
    code.dataset.keep = `approve-${w.id}`;
    const go = el('button', 'btn primary', 'Approve');
    go.type = 'submit';
    go.disabled = busy.has('approve');
    f.append(code, button('btn', 'Cancel', () => { approving = null; drawn = null; renderView(); }), go,
      el('p', 'prose sub', 'If you can\'t see that browser, or its code isn\'t there, don\'t approve: something between it and this Mac may be pretending.'));
    f.addEventListener('submit', async e => {
      e.preventDefault();
      if (code.value.replace(/\D/g, '').length !== 6) return toast('The code is the 6 digits the browser shows.', true);
      const r = await post('/api/accounts/approve', { code: code.value }, 'approve');
      if (r?.confirm) { approved = r; approving = null; drawn = null; renderView(); }
    });
    return f;
  }

  // Pairing, as the Mac app's pair sheet: a one-time code on a ticket, who's signed in,
  // and this browser itself. A paired browser can't pair others or see the list.
  let pairCode = null, remotePair = null;
  // A QR code from the server's grid, drawn as one path of dark squares.
  function qrSvg(grid) {
    const n = grid.length, q = 4, size = n + q * 2;
    let d = '';
    grid.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x + q} ${y + q}h1v1h-1z`; }));
    const s = svg('svg', { viewBox: `0 0 ${size} ${size}`, class: 'qr', role: 'img', 'aria-label': 'QR code for the pairing link', 'shape-rendering': 'crispEdges' });
    s.append(svg('rect', { width: size, height: size, fill: '#fff' }), svg('path', { d, fill: '#111113' }));
    return s;
  }
  function pairing() {
    const out = [];
    if (!T.remote) {
      const row = el('div', 'hookrow');
      row.append(el('p', 'prose', 'A one-time code signs in a browser or Claude. It works once, for ten minutes.'));
      const b = button('btn primary', pairCode ? 'New code' : 'Connect a browser or Claude', async () => {
        const r = await post('/api/pair', {}, 'pair');
        if (r?.code) { pairCode = { code: r.code, at: Date.now() }; drawn = null; renderView(); }
      });
      b.disabled = busy.has('pair');
      row.append(b);
      out.push(row);
      // A phone, or a browser anywhere: dibs pair --remote's link, and its QR code to scan.
      const far = el('div', 'hookrow');
      far.append(el('p', 'prose', 'A phone or a browser away from this Mac pairs through the encrypted relay at app.dibs.cc. Each code works once, for ten minutes, and can only look unless you let it act.'));
      const acts = el('div', 'btn-row');
      for (const [act, talk, label] of [[false, false, 'Pair a phone to look'], [true, false, 'Pair a phone that can change jobs'], [false, true, 'Pair a phone that can message agents'], [true, true, 'Pair a phone that can do both']]) {
        const b2 = button(`btn${act ? '' : ' primary'}`, label, async () => {
          const r = await post('/api/pair/remote', { act, talk }, 'pair-remote');
          if (r?.link) { remotePair = { ...r, at: Date.now() }; drawn = null; renderView(); }
        });
        b2.disabled = busy.has('pair-remote');
        acts.append(b2);
      }
      far.append(acts);
      out.push(far);
      if (remotePair && Date.now() - remotePair.at < 10 * 6e4) {
        const wrap = el('div', 'ticket-wrap code-wrap');
        const t = el('div', 'ticket code-ticket qr-ticket');
        const link = el('a', 'code-link', remotePair.link);
        link.href = remotePair.link;
        link.target = '_blank';
        link.rel = 'noreferrer';
        const words = el('div', 'qr-text');
        // A dibs from before typed codes prints none: then the QR code and the link alone.
        if (remotePair.code) words.append(el('span', 'code-big', remotePair.code), el('span', 'code-note', 'Scan it with your phone, or type the code at app.dibs.cc.'));
        words.append(el('span', 'code-note', `${remotePair.talk && remotePair.act ? 'It can message agents and answer them, with Face ID every time. It can also stop, pause and reorder jobs and change settings, with no Face ID.' : remotePair.talk ? 'It can message agents and answer them, with Face ID every time. It can\'t change jobs or settings.' : remotePair.act ? 'It can act: boost, pause, resume and stop jobs, cap agents, set the speed, cancel runs for later.' : 'It can only look.'} Good until ${clock(remotePair.at + 10 * 6e4)}.`), link);
        t.append(qrSvg(remotePair.qr), el('i', 'perf'), words);
        wrap.append(t);
        out.push(wrap);
      }
      if (pairCode && Date.now() - pairCode.at < 10 * 6e4) {
        const wrap = el('div', 'ticket-wrap code-wrap');
        const t = el('div', 'ticket code-ticket');
        t.append(el('span', 'code-big', pairCode.code), el('i', 'perf'), el('span', 'code-note', `Good until ${clock(pairCode.at + 10 * 6e4)}. Type it on the dibs page, or where Claude asks for it.`));
        wrap.append(t);
        out.push(wrap);
      }
      const list = side.paired || [];
      const box = el('div', 'list');
      for (const c of list) {
        const r = el('div', 'lrow still');
        const main = el('span', 'l-main');
        main.append(el('b', null, c.what), el('span', 'l-sub', ` ${c.when}`));
        const key = `revoke-${c.id}`;
        const x = button('btn small', 'Sign out', () => post('/api/pair/revoke', { id: c.id }, key));
        x.disabled = busy.has(key);
        r.append(main, x);
        box.append(r);
      }
      if (list.length) {
        const all = button('btn small quiet', 'Sign out all', () => post('/api/pair/revoke', { id: 'all' }, 'revoke-all').then(r => { if (r && !r.error) { token.set(null); signin(true); } }));
        const h = el('div', 'sec-head sub');
        h.append(el('h3', null, 'Signed in'), all);
        out.push(h, box);
      }
    }
    const me = el('div', 'hookrow');
    me.append(el('p', 'prose', T.remote ? 'This browser is paired with your Mac through the relay. Forgetting it here deletes its key; pair again with dibs pair --remote.'
      : 'This page stays signed in for 30 days in this browser. dibs pair --list shows everything signed in; dibs pair --revoke all signs them all out.'));
    me.append(button('btn', T.remote ? 'Forget this browser' : 'Sign out here', async () => {
      if (T.remote) await T.forget();
      else {
        await T.fetchApi('POST', '/api/logout').catch(() => {});
        token.set(null);
      }
      signin(true);
    }));
    out.push(me);
    return out;
  }

  // ---- Keys and the command palette -----------------------------------------
  // H opens Home, 1 to 9 and 0 the views after it in the rail's order, comma opens Settings, / or
  // Cmd-K (Ctrl-K) opens the palette: every view, agent, job and question, and
  // the speed, found by typing a few letters of it.
  const KEYS = Object.fromEntries([['h', 'home'], ...VIEWS.slice(1, 11).map((v, i) => [String((i + 1) % 10), v]), [',', 'settings']]);
  const keyOf = v => Object.keys(KEYS).find(k => KEYS[k] === v);
  for (const b of document.querySelectorAll('.view[data-view]')) { const k = keyOf(b.dataset.view); if (k) b.title = `${TITLES[b.dataset.view]} (${k})`; }

  function commands() {
    const out = VIEWS.map(v => ({ group: 'Go to', label: TITLES[v], hint: keyOf(v) || '', run: () => go(v) }));
    if (!data) return out;
    out.push({ group: 'Agent', label: 'Everyone', run: () => go(['now', 'stats', 'progress'].includes(view) ? view : 'now', '') });
    for (const a of data.agents) out.push({ group: 'Agent', label: a.who, hint: a.jobs.length ? `${a.jobs.length} job${a.jobs.length > 1 ? 's' : ''}` : '', run: () => go(['now', 'stats', 'progress'].includes(view) ? view : 'now', a.who) });
    for (const j of data.jobs) out.push({ group: 'Job', label: `#${j.id} ${j.who}: ${j.purpose || j.cmd || ''}`, hint: `${j.state} · ${j.res.map(resName).join(' + ')}`, words: j.res.join(' '), run: () => jobSheet(j.id) });
    for (const q of (side.questions?.questions || []).filter(x => x.state === 'open')) out.push({ group: 'Answer', label: `${q.agent || q.who}: ${q.text}`, run: () => go('questions') });
    for (const t of side.threads?.threads || data.agents.map(a => ({ to: a.who }))) out.push({ group: 'Message', label: t.to === side.threads?.desk ? 'dibs' : t.to, run: () => { thread = t.to; go('messages', ''); } });
    if (canAct()) for (const p of ['quiet', 'normal', 'max', 'off']) out.push({ group: 'Speed', label: NAMES[p], hint: data.machine?.pace === p ? 'now' : '', run: () => post('/api/pace', { pace: p }, 'pace') });
    // dibs halt: every running agent is told, in your words, so only on the Mac itself.
    if (!remote()) {
      if (data.halt) out.push({ group: 'Hold', label: 'Let new jobs start again', run: () => post('/api/halt/off', {}, 'halt') });
      for (const [span, label] of [['10m', '10 minutes'], ['30m', '30 minutes'], ['1h', 'an hour']])
        out.push({ group: 'Hold', label: `Hold every new job for ${label}`, hint: 'running ones go on', words: 'pause everyone stop halt', run: () => post('/api/halt', { for: span }, 'halt') });
      out.push({ group: 'Message', label: 'Everyone running', words: 'all agents', run: () => { thread = NEW; everyone = true; go('messages', ''); } });
    }
    if (!T.remote) out.push({ group: 'Connect', label: 'Connect a browser or Claude', run: () => go('settings') }, { group: 'Connect', label: 'Connect a phone', run: () => go('settings') });
    return out;
  }

  let palItems = [], palAt = 0;
  function palette() {
    let d = $('palette');
    if (!d) {
      d = el('dialog', 'palette');
      d.id = 'palette';
      d.setAttribute('aria-label', 'Go to or do');
      const input = el('input', 'pal-input');
      input.placeholder = 'Go to a view, an agent, a job, a question';
      input.setAttribute('aria-label', 'Search');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-controls', 'pal-list');
      const list = el('ul', 'pal-list');
      list.id = 'pal-list';
      list.setAttribute('role', 'listbox');
      d.append(input, list);
      input.addEventListener('input', () => { palAt = 0; drawPalette(); });
      input.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); palAt = (palAt + (e.key === 'ArrowDown' ? 1 : -1) + palItems.length) % Math.max(1, palItems.length); drawPalette(); }
        if (e.key === 'Enter' && palItems[palAt]) { e.preventDefault(); const c = palItems[palAt]; d.close(); c.run(); }
      });
      d.addEventListener('click', e => { if (e.target === d) d.close(); });
      document.body.append(d);
    }
    d.querySelector('input').value = '';
    palAt = 0;
    drawPalette();
    d.showModal();
    d.querySelector('input').focus();
  }
  // Matches every word typed, anywhere in the group or the label; earlier matches first.
  function drawPalette() {
    const d = $('palette');
    const words = d.querySelector('input').value.toLowerCase().split(/\s+/).filter(Boolean);
    palItems = commands().map(c => ({ c, text: `${c.group} ${c.label} ${c.hint || ''} ${c.words || ''}`.toLowerCase() }))
      .filter(x => words.every(w => x.text.includes(w)))
      .sort((a, b) => (words.length ? a.text.indexOf(words[0]) - b.text.indexOf(words[0]) : 0))
      .slice(0, 40).map(x => x.c);
    const list = d.querySelector('ul');
    list.replaceChildren(...palItems.map((c, i) => {
      const li = el('li', `pal-item${i === palAt ? ' on' : ''}`);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === palAt));
      li.append(el('span', 'pal-group', c.group), el('span', 'pal-label', c.label), el('span', 'pal-hint', c.hint || ''));
      li.addEventListener('click', () => { d.close(); c.run(); });
      li.addEventListener('pointermove', () => { if (palAt !== i) { palAt = i; drawPalette(); } });
      return li;
    }));
    if (!palItems.length) list.append(el('li', 'pal-none', 'Nothing matches.'));
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); return palette(); }
    const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
    if (typing || e.metaKey || e.ctrlKey || e.altKey || $('signin').hidden === false || document.querySelector('dialog[open]')) return;
    if (e.key === '/') { e.preventDefault(); return palette(); }
    if (KEYS[e.key]) { e.preventDefault(); go(KEYS[e.key]); }
  });

  // ---- Wiring ----------------------------------------------------------------

  document.querySelector('.rail').addEventListener('click', e => {
    const v = e.target.closest('.view');
    if (v) return go(v.dataset.view);
    const row = e.target.closest('.rail-row');
    if (!row) return;
    const who = row.dataset.agent;
    if (view === 'messages') { thread = who || null; chosen = who; return go('messages', who); }
    go(['now', 'stats', 'progress'].includes(view) ? view : 'now', who);
  });

  for (const [id, yes] of [['talk-yes', true], ['talk-no', false]]) {
    $(id).addEventListener('click', async () => {
      $('talk-error').textContent = '';
      try { await T.setupTalk(yes); } catch { $('talk-error').textContent = 'Face ID didn\'t finish, so nothing was set up. Try again, or skip.'; }
    });
  }

  $('signin-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    $('signin-error').textContent = '';
    btn.disabled = true;
    btn.textContent = 'Checking';
    if (T.remote) {
      try {
        const link = await T._internals.codeLink($('code').value);
        $('code').value = '';
        T.pairWith(link).catch(() => {});
      } catch (x) {
        $('signin-error').textContent = x.message;
        $('code').select();
      }
      btn.disabled = false;
      btn.textContent = 'Pair';
      return;
    }
    try {
      const r = await T.fetchApi('POST', '/api/login', { code: $('code').value });
      if (r.status !== 200) throw new Error(r.json?.error || 'That did not work.');
      token.set(r.json.token);
      $('code').value = '';
      await load();
    } catch (x) {
      $('signin-error').textContent = x.message;
      $('code').select();
    }
    btn.disabled = false;
    btn.textContent = 'Sign in';
  });

  let resized = 0, lastW = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth === lastW) return;
    lastW = innerWidth;
    cancelAnimationFrame(resized);
    resized = requestAnimationFrame(() => said() && render());
  });
  addEventListener('hashchange', () => { const [v, who] = parseHash(); if (v !== view || who !== chosen) go(v, who); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return looked();
    back();
    load();
  });
  addEventListener('pagehide', looked);
  // On a phone the views are one sideways row: a fade at whichever edge has more past it.
  function edges() {
    for (const v of [$('views'), $('screens')]) {
      v.classList.toggle('more-right', v.scrollLeft + v.clientWidth < v.scrollWidth - 4);
      v.classList.toggle('more-left', v.scrollLeft > 4);
    }
  }
  // Used even when this browser has a sign-in kept: that one may have run out.
  if (fromOpen && !T.remote) {
    try {
      const r = await T.fetchApi('POST', '/api/login', { code: fromOpen });
      if (r.status === 200) token.set(r.json.token);
    } catch {}
  }
  drawMenu();
  for (const id of ['views', 'screens']) $(id).addEventListener('scroll', edges, { passive: true });
  addEventListener('resize', edges);
  // A view's data comes in while the pointer is still on its way to the click.
  for (const ev of ['pointerenter', 'focusin']) for (const id of ['views', 'screens']) $(id).addEventListener(ev, e => prefetch(e.target.closest?.('.view')?.dataset.view), true);
  load();
})();
