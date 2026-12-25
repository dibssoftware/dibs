// Node versions with a known hole dibs shouldn't run its long-lived parts on.
// CVE-2026-111497 ("Node2Shell", 2026-10-21): an out-of-bounds write in the
// Brotli decoder, reachable through any br-encoded body. The 2026-12-09
// releases fixed four more High holes (HTTP/2 use-after-free, two TLS
// verification bypasses, an event-loop hang) in 22.24.0, 24.24.0 and 26.15.0,
// and 26.15.1 fixed the JSON.parse memory corruption (CVE-2026-143945) that
// only 26.x has. Other lines older than 27 get no fix.
const FIXED = { 22: [22, 24, 0], 24: [24, 24, 0], 26: [26, 15, 1] };
const FIRST_SAFE_MAJOR = 27;

// null when this Node is fine, else a sentence saying why it isn't.
export function unpatched(version = process.versions.node) {
  const v = String(version).replace(/^v/, '').split('.').map(Number);
  const fix = FIXED[v[0]];
  const why = `Node ${v.join('.')} has known holes (CVE-2026-111497, the 2026-12-09 releases, CVE-2026-143945)`;
  if (v[0] >= FIRST_SAFE_MAJOR) return null;
  if (!fix) return `${why}, and Node ${v[0]} gets no fix. Use Node 22.24.0, 24.24.0, 26.15.1 or newer`;
  for (let i = 1; i < 3; i++) if (v[i] !== fix[i]) return v[i] > fix[i] ? null : `${why}. Upgrade to ${fix.join('.')} or newer`;
  return null;
}
