# dibs from anywhere: the encrypted relay

`dibs pair --remote` pairs a phone or any browser with this Mac. The browser then opens https://app.dibs.cc and sees the same page `dibs web` serves at 127.0.0.1:7421, carried end to end encrypted through a relay that only forwards opaque frames. The relay (a Cloudflare Worker, `relay/` in this repo) never holds a key, a pairing secret or a byte of the board.

Turn it on:

```bash
dibs service install relay     # keeps the outbound connection up, with backoff; off until you do this
dibs pair --remote             # shows a QR code and a code; scan it with the phone or type the code at app.dibs.cc. That browser can only look
dibs pair --remote --allow-actions   # the same, and that browser may also boost, pause, resume and stop jobs, cap an agent, set the pace and cancel scheduled runs
dibs pair --remote --allow-talk      # all that, and that phone may message agents and answer their questions, with Face ID every time (below)
dibs pair --list               # local sign-ins and remote devices
dibs pair --revoke <id|all>    # a revoked device's open session ends within 25 seconds
dibs service status relay      # connected or not, since when, how many devices
```

## Keys

| key | where | what it does |
|---|---|---|
| Mac identity, Ed25519 | `~/.dibs/relay-keys.json` (0600), never sent | signs every pairing answer and session handshake; browsers pin its fingerprint |
| Mac relay key, Ed25519 | same file | proves to the relay that this Mac owns its machine id; opens no session, decrypts nothing |
| device key, Ed25519 | the browser's IndexedDB, made with `extractable: false` | signs the device's half of each handshake; page script can use it but never read it |
| talking key, P-256 | the phone's Secure Enclave, or a WebAuthn credential; only for `--allow-talk` | signs each message or answer, only after Face ID or the passcode (see "Talking from a phone") |
| session keys, AES-256-GCM | memory only, per connection | one per direction, from a fresh X25519 exchange |

Machine id `mid` = first 16 bytes of SHA-256("dibs-mid-v1\0" ‖ relay public key), base64url (22 characters). Fingerprint `fp` = SHA-256("dibs-fp-v1\0" ‖ identity public key), base64url (43 characters).

## Encoding

`tx(label, f1, f2, ...)` is every item as a 4-byte big-endian length followed by its bytes, so two different transcripts never encode the same. All binary fields travel as base64url and are checked for exact length. Messages between the page and the Mac are binary WebSocket messages: `0x01` followed by UTF-8 JSON for handshake messages, `0x02` followed by an encrypted frame.

## Pairing

`dibs pair --remote` makes a 32-byte random `secret` and prints

```
https://app.dibs.cc/#p=<mid>.<secret>.<fp>
```

The fragment never goes in a request, and the page removes it from the address bar (`history.replaceState`) before any other code runs. The Mac keeps only what's derived from the secret, for ten minutes: `pid` = HKDF(secret, info "dibs-relay-v1 pair id", 16 bytes), the HMAC key `kp` (info "... pair key"), the name key `kn` (info "... pair name"), and the hash of the pairing ticket `pt` (info "... pair ticket", 32 bytes), which it registers with the relay. The page sends `pt` to the relay to get into the pairing pool; the relay can't derive anything else from it.

1. **pair1**, browser to Mac: `{t, pid, d, nb, name, sig, mac}`. `d` is the new device public key, `nb` 32 random bytes, `name` is the device's name ("Safari on iPhone") padded to 64 bytes, followed by the device's 32-byte random relay token `rt`, sealed together with AES-GCM under `kn` (random nonce), so the relay learns neither the name, its length, nor the token. `T1 = tx("dibs-pair1-v1", mid, pid, d, nb, name)`, `sig = Sign_d(T1)`, `mac = HMAC(kp, T1 ‖ sig)`.
   A phone pairing with a `--allow-talk` link also sends `tk`, its talking key sealed under `kn`, and then `T1 = tx("dibs-pair1-v1", mid, pid, d, nb, name, tk)` (see "Talking from a phone").
   The Mac finds the pending link by `pid` (gone or expired: `pair-expired`), checks `mac` in constant time (three failures burn the link), checks `sig`, decrypts the name, and only then, under one lock, deletes the link and stores the device `{pub: d, name, rth, created}` under a random 16-byte id `did`, where `rth` is the first 16 bytes of SHA-256("dibs-relay-token-v1\0" ‖ rt). It sends the relay the new list of token hashes, then `{t: "admit", ch, h: rth}` for the pairing tab.
2. **pair2**, Mac to browser: `{t, m, nm, did, sig, mac}`. `m` is the Mac's identity key, `nm` 32 random bytes. `T2 = tx("dibs-pair2-v1", mid, pid, d, nb, name, m, nm, did)`, `sig = Sign_M(T2)`, `mac = HMAC(kp, T2 ‖ sig)`.
   The browser requires `fingerprint(m) == fp` from the link, then the HMAC, then the signature, and only then stores `{mid, m, fp, did, device key pair}`.

So pairing needs the secret (256 bits, one use, ten minutes; there's nothing to brute force), and a relay that swaps either key is caught: the device key by the HMAC and the device's own signature, the Mac's key by the fingerprint and the HMAC.

### The typed code

Beside the QR code, `dibs pair --remote` shows a code to type at app.dibs.cc instead, like `7KQM-2XRP-9DHT`: 12 Crockford base32 characters (no I, L, O or U; the page reads O as 0 and I and L as 1). The first 4 are a drop name `R`, the other 8 are `K`, 40 random bits that never leave the Mac or the person's eyes.

The Mac seals the link's fragment, `<mid>.<secret>.<fp>`, with AES-256-GCM under PBKDF2-SHA256(`K`, salt "dibs-code-v1" ‖ `R`, 600,000 iterations), a random 12-byte nonce and the salt as associated data, and sends the box to the relay as `{t: "drops", d: [{r, b, exp}]}` over its authenticated socket, the whole list of its open links' boxes each time it changes. The relay's code index keeps each box under `R` for the machine that sent it, until the link's ten minutes run out or the Mac stops listing it: when the link is used, revoked, or replaced past five open links.

A name another machine already holds stays theirs. The relay answers every drops message with `{t: "drops-res", ok, taken}`, the names it now holds for this Mac and the ones another machine holds, and `dibs pair --remote` waits up to 5 seconds for that answer before printing its code. A taken name gets the same link sealed again under a fresh code (three tries, then no code, only the QR code); no answer prints the code with a warning that it may not work yet. So the code it prints is one the relay took.

The page sends `R` to `POST /pair/code`, same origin only, and gets the box back, at most 3 times per box. A name nobody holds, an expired box and one already handed out 3 times all get the same 404. It derives the key from `K`, opens the box, and pairs with the link inside exactly as if the QR code had been scanned. A wrong `K` fails in the page, which keeps the box, so retyping never fetches again.

The relay never sees `K`. Whoever holds a box (the relay, or someone who guessed a live `R` out of 1,048,576 within the per-address limits) has 2^40 keys to try at 600,000 PBKDF2 rounds each: 3.3e17 HMAC-SHA256 calls on average. A top-end GPU does about 9e9 a second, so opening one box inside its ten minutes takes some 60,000 of them, and what's inside is worthless once those ten minutes are up or the link is used. The worst a guesser can do cheaply is spend a live box's 3 fetches; the person then runs `dibs pair --remote` again.

## A session

Every connection, including the first right after pairing:

1. **hello1**, browser: `{t, did, eb, nb}`: a fresh X25519 public key `eb` and 32 random bytes.
   The Mac refuses an unknown `did` (`unpaired`). Otherwise it makes its own X25519 pair `em`, 32 random bytes `nm`, and `TH = tx("dibs-hs-v1", mid, did, D, eb, nb, M, em, nm)` where `D` is the stored device key and `M` its identity key. It rejects an all-zero shared secret.
2. **hello2**, Mac: `{t, em, nm, sig}`, `sig = Sign_M(tx("dibs-hs2-v1", TH))`. The browser builds `TH` from its own view (the `M` it pinned at pairing) and verifies, so a relay answering with its own keys is caught here, before the browser has sent anything but a public key.
3. **hello3**, browser: `{t, sig}`, `sig = Sign_D(tx("dibs-hs3-v1", TH, sigM))`. The Mac verifies it against `D` and checks the device is still paired.

Keys: `salt = SHA-256(tx("dibs-hs-keys-v1", TH, sigM, sigD))`; from the X25519 shared secret, HKDF-SHA-256 with that salt gives `k_b2m` (info "dibs-relay-v1 key b2m"), `k_m2b` ("... key m2b") and the session id `sid` ("... sid"). Both ephemeral private keys are dropped after the exchange, so a later theft of the long-term keys reveals no recorded session (forward secrecy). Both sides signed the same transcript (mutual authentication); a replayed hello3 fails because the Mac's `em` and `nm` are new every time.

4. **ready**: the Mac's first encrypted frame (key confirmation). The page may send its first call right behind hello3, sealed under keys bound to the Mac's signed ephemeral key, so only that Mac can read it; it reads no answer before it decrypts this, and a session without it dies with every call on it. The Mac handles hello3 before the next frame, so the call finds the keys in place.

## Frames

```
0x02 | seq (8 bytes, big-endian) | AES-256-GCM ciphertext | tag (16)
nonce = 4 zero bytes | seq
AAD   = "dibs-frame-v1" | sid | direction (1 = browser to Mac, 2 = Mac to browser) | the 9 header bytes
```

Each side's `seq` starts at 0, and the receiver accepts only exactly the next one. A replayed, dropped, reordered, altered or cross-session frame fails, and any failure closes the session (the page reconnects with new keys). Plaintext is a 4-byte length, the JSON, and zeros up to the next bucket of 1, 4, 16, 64, 256 KiB, 1 or 4 MiB; requests are capped at 64 KiB. Messages: `{t: "req", id, method, path, body}` from the page, `{t: "res", id, status, json}` from the Mac. The Mac runs a request only after it decrypts, only for `/api/...` paths, only if the device is still in `relay.json` at that moment, and only if the device may. Remote calls go through an allow-list, checked in the relay connector and again in `api()`, on the path as `api()` parses it (so `/api/x/../hook` is `/api/hook`):

- any paired device: GET `/api/board` (with `?posts=0` the day's posts stay apart, for `/api/posts`), `/api/posts`, `/api/questions`, `/api/threads`, `/api/later`, `/api/envs` (each project's environments: who has each, what was left on it), `/api/recap`, `/api/brief` (what needs the person, their agents, what finished), `/api/changes` (answered when a message or a question comes, 25 seconds at most, so the page shows it then), `/api/decisions` (every decision kept, newest first; `?about=words` for the closest), `/api/work` (work items with their logs and proof), `/api/agents` (each agent in plain words), `/api/runs/<id>` (one run's details), `/api/secrets` (stored credentials' names, rules and uses, never a value), `/api/history`, `/api/stats`, `/api/settings`, `/api/machines`, `/api/rules` (the standing rules), `/api/pending` (everything waiting on the person: open questions, polls, needs-you notes), `/api/file/<id>` and `/api/link/<id>` (what a message carries: a file sent with it, a file or folder shared live), `/api/paired` (the paired devices, so the app can show who else reaches this Mac), and POST `/api/push`, which signs that device up for notifications and nothing else (see "Notifications");
- a device paired with `--allow-actions`, also: POST `/api/jobs/<id>/boost|pause|resume|stop`, `/api/cap`, `/api/pace`, `/api/later/<id>/cancel`, `/api/alerts/dismiss`, `/api/hours`, `/api/attention` (the notification cap), `/api/decisions/<id>/revoke`, `/api/rules/<id>/remove`, `/api/secrets/revoke`, `/api/handoffs/<id>/drop`, `/api/work/<id>/drop`, `/api/seen` (marks a thread seen), `/api/reveal` (shows a file in Finder), and `/api/read` (none of these tells an agent anything, so they need no signature);
- a phone paired with `--allow-talk`, also, and only with a fresh signature from its talking key on each call: POST `/api/vote` (a vote on a poll, which reaches the agent that asked), `/api/pending/clear`, `/api/questions/<id>/answer`, `/api/questions/<id>/dismiss`, `/api/rules` (a new standing rule, which answers questions in the person's place from then on), `/api/handoffs/<id>/give` (sends an agent work), `/api/tell`, `/api/tell/all`, `/api/halt`, `/api/halt/off`, and `/api/pair/revoke` (signing a device out, which a stolen phone mustn't do without Face ID). These reach agents as "Message from the person", which agents act on, shell commands included, so without `--allow-talk` they're 403 like the rest;
- everything else is 403, a route added later included, so new routes are local-only until someone decides otherwise. That covers installing the hook (it edits `~/.claude/settings.json`), pairing new devices and machines, and accounts.

A reason sent with an unsigned remote action is dropped: the action runs, but no words from a paired browser reach an agent as the person's unless the call was signed after Face ID (a halt's reason). A remote action runs the CLI with `DIBS_VIA`, so the record names the device: the job's `by` (a stop's `stopBy`, a pause's `by`, which the job's agent is told), the override event and `logChange` all read "the person via Safari on iPhone (remote 1a2b3c4d)": a label from the page's fixed vocabulary (browser and system, or "a browser" for any name the page wouldn't have made, since the device chooses its own name and this text reaches agents), and the start of its id, the one `dibs pair --revoke` takes. The device's own name appears only in `dibs pair --list`. `dibs pair --list` shows each device as "can talk (Face ID each time) and act", "can act" or "look only", and every `dibs pair --remote` is logged with whether it allowed actions and talking. Sessions end after 12 hours; the page reconnects.

Errors before a session exists (`{t: "err", code}`) are unauthenticated, so the relay could write them. The page believes only four codes (`unpaired`, `pair-expired`, `bad-pair`, `bad-hello`), shows only its own fixed sentence for each, and never deletes keys because of one. Nothing else the relay sends reaches the page as words either: WebSocket close reasons are ignored, and every message the page shows about the connection is one of its own.

## Files through the relay

A message can carry files and live links (dibs say --file, --report, --link; the shapes are in docs/reference.md). Answers through the relay are JSON in frames of at most 4 MiB, so file bytes come as base64, at most 2 MiB of the file per answer (`RELAY_CHUNK` in src/media.mjs):

- GET `/api/file/<id>[?range=<start>-<end>]` answers `{id, name, mime, kind, size, start, end, data, next?}`: `data` is the bytes from `start` to `end` (inclusive) in base64, status 200 when that's the whole file and 206 when it's a part. `next` is the range to ask for after it (`"2097152-"`), absent at the end. `range` reads as HTTP's Range does: `100-199`, `100-` (to the end, capped at a piece), `-500` (the last 500 bytes). A range outside the file is 416 with the `size`.
- GET `/api/link/<id>[?path=<relative path>]` answers a folder's listing (`{id, name, root, path, isDir: true, entries: [{name, path, isDir, size, mtime, kind, mime}], more?}`) or, for a file under it, the same pieces as `/api/file`. A path that leaves the shared folder, by `..` or through a symlink, or a key-looking file, is 403; a link more than a week old is 404.

A 25 MB file is 13 answers. On the Mac's own page (`http://127.0.0.1:7421`) the same paths answer raw bytes with the file's `Content-Type`, `Accept-Ranges: bytes`, and 206 with `Content-Range` for an HTTP `Range` header, so a PDF viewer can stream it.

## Talking from a phone

`dibs pair --remote --allow-talk` (or `dibs connect --phone --allow-talk`) pairs a phone that may also message agents and answer their questions. It implies `--allow-actions`, whose calls carry no signature and ask for no Face ID, unless `--no-actions` is given too. `dibs connect --no-actions <id>` takes acting from a device already paired. (The dibs app through 0.0.196 still shows the buttons to a phone that may talk but not act; the Mac refuses them.) Those calls reach agents as "Message from the person", and agents act on them, so a phone that can talk is remote control of the Mac. Each such phone holds a second key, its **talking key**, that signs only after Face ID (or the device passcode), and every talk call carries a fresh signature from it. The device key alone (the one in every handshake) can't talk.

`dibs connect --account --allow-talk` is refused: an account's browsers all share one device key, and a talking key belongs to one phone.

### The link

A `--allow-talk` link ends in `.t`:

```
https://app.dibs.cc/#p=<mid>.<secret>.<fp>.t
```

The typed code's box holds the same fragment, `.t` included. The `.t` tells the phone to make its talking key before it sends pair1. A phone that pairs without one (the `.t` stripped, or a page from before this) gets a device that can act but not talk.

### The talking key

A P-256 key, sent as its uncompressed point: 65 bytes, `0x04 || X || Y`, base64url (87 characters).

- **kind `raw`**, the dibs iPhone app: a Secure Enclave key whose access control requires biometry, made with `SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .biometryCurrentSet], nil)` and `SecureEnclave.P256.Signing.PrivateKey(accessControl:)`. `pub` is its `publicKey.x963Representation`.
- **kind `webauthn`**, the page at app.dibs.cc: a WebAuthn credential, relying party `app.dibs.cc`, algorithm ES256 (-7), `userVerification: "required"`. `pub` is `response.getPublicKey()` (SPKI) reduced to its 65-byte point, and `cred` is the credential's `rawId`, base64url.

In pair1 it travels as `tk`:

```
plain = UTF-8 JSON: {"kind":"raw","pub":"<pub>"}   or   {"kind":"webauthn","pub":"<pub>","cred":"<rawId>"}
tk    = base64url( iv (12 random bytes) || AES-256-GCM(key kn, iv, plain, additional data "dibs-pair-talk-v1") || tag (16) )
```

`kn` is the name key from pairing (HKDF of the link's secret, info "dibs-relay-v1 pair name"). With `tk` present, the transcript the device signs and the link's HMAC covers is `T1 = tx("dibs-pair1-v1", mid, pid, d, nb, name, tk)`, with `tk` as its raw box bytes, so a relay can't swap the key. Without it, T1 is as before. The box is at most 2048 bytes. pair2 is unchanged.

The Mac keeps the key only for a `--allow-talk` link, on the device record as `talk: true, tk: {kind, pub, cred?}` (a key sent with any other link is ignored). A key that isn't a valid P-256 point, or a box that doesn't open, fails the pairing with `bad-pair`.

### A talk call

The routes: POST `/api/questions/<id>/answer` `{"text": ..., "asked": ...}` (`asked`, the question as shown, is optional), POST `/api/questions/<id>/dismiss` `{}`, POST `/api/tell` `{"to": ..., "text": ...}`, POST `/api/vote` `{"poll": "p3", "options": "one choice a line"}` (a list would not sign: values are strings or booleans), POST `/api/pending/clear` `{"id": "q12" | "p3" | "m40"}`. Each goes in an ordinary `{t: "req", id, method, path, body}` frame, with one more field in the body, `uv`:

1. **Body bytes `B`.** The body's fields other than `uv`, sorted by name, written `{"name":value,"name":value}` with no spaces. Names are 1 to 32 ASCII letters; values are strings or `true`/`false` (anything else is refused). Strings are written as JavaScript's `JSON.stringify` writes them: `"` as `\"`, `\` as `\\`, U+0008 `\b`, U+0009 `\t`, U+000A `\n`, U+000C `\f`, U+000D `\r`, any other U+0000 to U+001F as `\u00xx` (lowercase hex), and everything else, `/` and non-ASCII included, as itself in UTF-8. An empty body is `{}`. Build this string by hand: a JSON encoder may escape `/` or order the names differently, and then the signature won't match.
2. **Time `t`**: milliseconds since 1970 UTC, an integer.
3. **Digest `D`** = SHA-256( tx("dibs-talk-v1", did, method, path, SHA-256(B), t as decimal ASCII) ). `did` is the device id from pair2 as its ASCII string, `method` is `"POST"`, and `path` is exactly the `path` string the frame carries.
4. **Signature.**
   - `raw`: an ECDSA P-256 signature with SHA-256 over the 32 bytes `D` (the signer hashes `D`; CryptoKit's `signature(for: D)` does), as raw `r || s`, 64 bytes, base64url. Face ID is the Secure Enclave's own check. `uv = {"t": t, "kind": "raw", "sig": "<r||s>"}`.
   - `webauthn`: `navigator.credentials.get` with `challenge` = `D`, `rpId` "app.dibs.cc", `allowCredentials` = the credential, `userVerification: "required"`. `uv = {"t": t, "kind": "webauthn", "authenticatorData": ..., "clientDataJSON": ..., "sig": <the assertion's DER signature>}`, each base64url.
5. Send the body with its own fields and `uv` beside them.

In Swift, for kind `raw`:

```swift
let b = canonical(body)                                     // step 1, by hand
let t = Int64(Date().timeIntervalSince1970 * 1000)
let d = Data(SHA256.hash(data: tx("dibs-talk-v1", [did, "POST", path].map { Data($0.utf8) } + [Data(SHA256.hash(data: b)), Data(String(t).utf8)])))
let sig = try talkKey.signature(for: d).rawRepresentation   // Face ID shows here
// tx(label, fields): for the label and then each field, a 4-byte big-endian length and the bytes
```

The Mac checks, in order: the device was paired with `--allow-talk` and has a key; `uv` is there with an integer `t` (else "needs Face ID each time"); `t` is within 120 seconds of the Mac's clock either way ("more than 2 minutes ago"); the kind is the device's, the body can be written as above, and the signature verifies ("didn't check out"). For `webauthn` that means: authenticatorData's first 32 bytes are SHA-256("app.dibs.cc"), its flags have user present (0x01) and user verified (0x04), clientDataJSON's `type` is `webauthn.get`, its `challenge` is base64url(`D`), its `origin` is `https://app.dibs.cc` and `crossOrigin` isn't true, and the signature verifies over authenticatorData || SHA-256(clientDataJSON). Last, under the lock on `relay.json`, `t` must be greater than the last `t` this device used, which it then records ("already used"), so a replayed call runs at most once. A refusal is a 403 with `{error, uv: true}`, and `api()` never runs. The Mac passes the body on without `uv`, and `api()` checks again that the call was signed.

A call that passes runs as the person, with `DIBS_VIA` set to the device's label and `DIBS_PROOF` to the signature (kept with what it queues, below): the message reaches the agent as "Message from the person via dibs app on iPhone (remote 1a2b3c4d): ...", and the answer, the `tell` and their events record `the person via ...` the same way. The label is from a fixed vocabulary (the page's browser names, and `dibs app on iPhone` or `dibs app on iPad` for the app, which should name itself that in pair1); any other name reads "a browser". `/api/board` says `canTalk` for the device, and the page shows Answer, Not now, the message box and New message only when it's true. Marking a thread read (POST `/api/read` `{"to": ...}`) isn't a talk call: any device paired with `--allow-actions` makes it without a signature (it was one in 0.0.182 and before; a signature sent with it now is ignored), so the app marks a thread read when the person opens it, with no Face ID.

### What a signature proves

The signature is checked twice. Once here, before `api()` runs the call, as above. And again when the message or answer the call queued reaches an agent: the Mac keeps the proof with it (`proof`: `{d: did, m: method, p: path, b: B as a string, uv}`, an optional field in `messages.json` and `questions.json`), and src/signed.mjs verifies `uv` over `B` against the device's `tk` in `relay.json` at that moment. Every file in `~/.dibs` can be written by any program running as this user, so the first check alone would let one write a message into `messages.json` that reads as the person's. With the second, only words the phone signed do: the message must be what the signed call made (the same text, to the agent named in `to`, or the answer to that question id, or the vote on that poll), the device must still be paired with `--allow-talk`, the signature at most a week old (messages are kept a week), and no message with the same signature already delivered to that agent. Anything else reaches the agent as an unverified message it shouldn't act on without asking (docs/questions.md, "Who a message is from"). An answer may carry `asked`, the question as the phone showed it (its first 300 characters); the Mac refuses the answer (409) if the question says otherwise now, and the agent is shown the signed words.

This protects the person's words from anything that can only write files: a compromised package, a script an agent was talked into running, an agent editing dibs's state. It doesn't protect against a program that rewrites dibs's code, the guard hook in Claude Code's settings, or the phone's public key in `relay.json`: what checks the signature runs as the same user, and such a program can change what it believes. Messages typed on the Mac itself (the local page, the dibs app, `dibs tell`) aren't signed at all yet; they reach agents marked as unsigned, from this Mac. A passkey on the local page (WebAuthn takes `localhost` as its relying party, not `127.0.0.1`) or a Secure Enclave key in the Mac app, behind Touch ID, would sign those the same way.

Worked example: `did` = `Bd3fXk9QAAAAAAAAAAAAAA`, POST `/api/tell` with body `{"to": "web-app", "text": "ship it"}`, `t` = 1764000000000.

- B: `{"text":"ship it","to":"web-app"}`
- SHA-256(B) (hex): `b764bd7416ac79f5a6ce4f79a85ca530305ae10722bcfa0dfe6f9eb62b8fe7ad`
- the tx bytes (hex): `0000000c646962732d74616c6b2d76310000001642643366586b3951414141414141414141414141414100000004504f5354000000092f6170692f74656c6c00000020b764bd7416ac79f5a6ce4f79a85ca530305ae10722bcfa0dfe6f9eb62b8fe7ad0000000d31373634303030303030303030`
- digest (hex): `e11efca4add6fadc2124f625f992313fc9f0e1a051e2bce05580bd6c713aa856`

## Notifications

The dibs iPhone app can be told when something reaches the person: a question only they can answer (`--one-way` or `--needs-you`), a note or reply an agent leaves them, a handoff no agent has taken in 10 minutes, or a hold on new jobs an agent put on. Neither the relay nor Apple reads a word of it.

**Signing up**, once per Mac and APNs token:

1. The app makes a 32-byte push key for that Mac and keeps it in the keychain of its App Group (`group.cc.dibs.phone`), which its notification extension shares, readable after the first unlock and never synced.
2. Over its session it calls POST `/api/push` `{"token": "<APNs token, hex>", "key": "<push key, base64url>"}`. The Mac stores both on that device's record as `push: {tok, key, at}`, for the session's own device whatever the body says; `{"off": true}` removes them. Any paired device may, since a notification says only what the device can already read. On the Mac's own page the route is refused.
3. In every connection's first message the app also tells the relay its APNs token: `{t: "hello", rt, apns: "<hex>", sb?: true}` (`sb` for a debug build, which Apple's sandbox serves). The relay takes it only from a tab its relay token proves is paired, and keeps it in that machine's object as `apns:<hash of rt>`, deleted when the Mac stops listing that hash.

**Sending.** The relay connector looks once a second at questions, threads, handoffs and the hold on new jobs. What's new for the person waits until nothing more has come for 5 seconds (30 at most), and each phone hears from the Mac at most once every 30 seconds, so ten notes buzz once. Outside the person's hours (`dibs hours`) only urgent questions go; the rest go when the hours start, if they still need the person. What's already there when notifications start never goes out. With two or more people (`dibs people`), a phone given to one of them (`dibs people set sam --device <id>`) hears only about that person's agents and what's everyone's, within their own hours and `--notify` setting; a phone nobody has been given hears only what's everyone's. `dibs connect --phone --for sam` pairs a phone that's sam's from the start.

What a notification says is JSON, `{v: 1, kind, title, body, q?, thread?, options?}`, padded with spaces to 512, 1024 or 2048 bytes and sealed per phone:

```
box = base64url( iv (12 random bytes) || AES-256-GCM(push key, iv, json, additional data "dibs-push-v1 <mid> <did>") || tag (16) )
```

The Mac sends the relay `{t: "push", id, n: [{h, tok, d: box}]}` over its authenticated socket, one item per phone. The relay sends each to Apple only if this Mac lists `h` now, its object holds an APNs token under `h`, and `tok` is that token; within 40 a minute per Mac (20 at once); otherwise it answers 403 or 429 for that item. What goes to Apple is `{aps: {alert: {title: "dibs", body: "Something needs you"}, mutable-content: 1, sound: "default"}, d: box, m: mid}`, to production APNs (or the sandbox for `sb`), topic `cc.dibs.phone`, signed with an ES256 provider token from the APNs key the Worker holds as a secret. The relay answers `{t: "push-res", id, r: [{h, status, reason?, gone?}]}`; on 410 (or a token Apple calls bad) it drops its entry and says `gone`, and the Mac drops the token from the device, so the app signs up again with its new one.

**On the phone**, the notification extension finds its key for `m`, opens the box and shows the title and body in place of the fixed words. A box that doesn't open, or a Mac it has no key for, leaves "Something needs you". A question's choices become the notification's buttons; each opens the app on that question with the choice picked, and sending it still takes Face ID. Tapping a notification opens its question or thread.

So the relay learns which machine notifies which APNs token and when, and the size of a padded box; Apple learns the same from its side. Neither learns what it says, who asked, or which kind of thing it was.

## The relay

| path | who | what the relay does |
|---|---|---|
| `wss://app.dibs.cc/ws/m/<mid>` | the Mac (also sends `{t: "tokens", h, p}`: the hashes of its paired browsers' relay tokens and of its open links' pairing tickets, and `{t: "drops", d}`, its open links' sealed code boxes, within a second of any change in `relay.json`) | sends a 32-byte challenge; the Mac answers with its relay public key and `Sign_R(tx("dibs-relay-auth-v1", mid, challenge, host))`. The relay checks that the key hashes to `<mid>` and the signature; then routes. The newest authenticated connection replaces the old one |
| `wss://app.dibs.cc/ws/b/<mid>` | a browser tab | only from the page's own Origin. A tab gets a slot only by proving it's paired: its first message is `{t: "hello", rt}` (the dibs app adds its APNs token, see "Notifications"), and the relay admits it if the hash of `rt` is one the Mac registered (compared in constant time), or `{t: "pair", ticket}` with a ticket whose hash the Mac registered for an open link, into a pool of 2 with a 30 s deadline that ends when the Mac admits it. A wrong ticket and no open link get the same answer, so the relay's answers say nothing about whether a link is open, and nobody without the link can take the pairing pool. Anything else (a byte, a made-up token, silence for 5 s) closes it. An admitted tab gets a random channel id; its binary messages go to the Mac prefixed with the id, and the Mac's go back by id. Text from the relay: `{t: "mac", up}`, and `{t: "refused", why: "unpaired" or "no-pairing"}`, which the page turns into its own words |
| `https://app.dibs.cc/pair/code` | the page or another computer's dibs (`POST {r}`; a browser on another site is refused) | a typed code's sealed box by its drop name (see "The typed code"), 3 times per box at most; the Worker's limit of 20 a minute per address and the code index's own count apply |
| `https://app.dibs.cc/` | anyone | the page, with the headers below |
| `https://dibs.cc/app`, `https://dibs.cc/app/*` | anyone | a 301 to `https://app.dibs.cc/`, which keeps the fragment. Exactly these two route patterns, so `/apple-touch-icon.png` and the like stay the waitlist's |

Limits: 20 connections a minute per address and role (Workers rate limiting), and 60 new tabs a minute per address in the machine's Durable Object. At most 16 paired tabs and linked computers per machine and 8 per address; at most 6 tabs waiting to prove themselves, 3 per address, and past 6 the oldest waiting goes, never the newcomer. A Mac socket has 10 seconds to authenticate, on its own timer; at most 8 wait at once, and past that the oldest waiting one is closed rather than the newcomer refused, so silent sockets can't lock the real Mac out. When the Mac goes offline every tab hears so and is closed 5 seconds later, whatever it sends meanwhile; a tab that arrives while it's offline is turned away at once. When the Mac reconnects, every admitted tab is closed so it proves itself to the new connection. A revoke reaches the relay within a second, and that device's open tabs are closed. Also 64 KiB per browser frame and 4 MiB per Mac frame, token buckets of 50 frames a second (burst 200) per tab and 200 (burst 400) for the Mac, tabs closed after 10 idle minutes, a Mac closed after 90 seconds without a ping. One Durable Object per machine id, whose storage holds only the APNs tokens of phones that signed up for notifications from that Mac; observability and logpush off, and nothing about a frame or a notification is logged.

## The page

- Its own origin, `app.dibs.cc`, not `dibs.cc/app`: the device key lives in that origin's IndexedDB, and anything else on the same origin (the waitlist page, a future blog) could use it. Keeping the origin to this one page keeps that surface to this one page.
- `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src wss://app.dibs.cc; ... base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`. No inline script, no third-party anything, no DOM HTML sinks.
- `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, COOP/COEP/CORP same-origin, a Permissions-Policy denying every device API.
- Subresource Integrity (SHA-384) on every script and stylesheet, and `hashes.txt` listing the hash of every file, the page itself included, so anyone can check what app.dibs.cc serves:

```bash
curl -s https://app.dibs.cc/ | openssl dgst -sha384 -binary | base64     # compare with relay/public/hashes.txt for /
```

## Remote MCP (mcp.dibs.cc)

`dibs relay mcp on` lets an MCP client somewhere else, such as a claude.ai connector on another Claude account, reach this Mac's MCP. The URL to give it is `https://mcp.dibs.cc/mcp`; `https://mcp.dibs.cc/<machine id>/mcp` works too. It's off until the person turns it on (`dibs relay mcp off` turns it off at once; `dibs service status relay` and `dibs pair --list` show which).

This part is **not end-to-end encrypted**. MCP clients speak HTTPS, and TLS ends at Cloudflare, so the relay carries these requests and answers in the clear on their way through. It stores none of it and logs no bodies.

### Sign-in codes

While remote MCP is on, `dibs pair` prints 12-character codes (60 bits, `XXXX-XXXX-XXXX`), good for sign-in here and through the relay; with it off they're 8 characters and local only. A code through the relay must be a long one. One use, ten minutes, as always.

### The bare host, https://mcp.dibs.cc/mcp

With no machine id in the URL, the relay finds the Mac three ways, and none of them lets it pretend to be one:

- **Discovery and registration** are answered by the relay itself, storing nothing. The issuer and resource are `https://mcp.dibs.cc`. A client id is `b.<payload>.<mac>`: the payload is the client's name and redirect URIs, and the mac is an HMAC under `REG_SECRET`, the one secret the relay holds. It signs registrations and nothing else; no Mac knows it, and it opens nothing on any Mac. The relay refuses an edited or unsigned client id at `/oauth/client`, `/oauth/authorize` and `/oauth/token`, and the Mac still checks the redirect exactly against the payload at sign-in and at token exchange.
- **Sign-in is routed by the code.** While remote MCP is on, the Mac lists the index hash of each live long code, SHA-256("dibs-mcp-code-v1\0" ‖ normalized code), with the relay over its authenticated socket. The relay keeps them in one code index (a Durable Object): hash to machine id, for the code's ten minutes at most, replaced whenever the Mac's list changes (a spent or revoked code drops out within a second; an accepted one is dropped at once), at most 10 per machine, and a machine can only replace its own entries. The sign-in page at `https://mcp.dibs.cc/authorize` sends the code; the relay hashes it, finds the machine, and forwards the request to that Mac, which checks the code itself. A malformed, unknown, expired or spent code gets exactly the answer a Mac gives a wrong code: the same 401, the same words, the same 800 ms.
- **Everything after is routed by tag.** The authorization code, access token and refresh token a Mac issues through the bare host start with `<machine id>.`; the relay routes `/oauth/token` and `/mcp` by it. The Mac checks the whole string by hash, so a token re-tagged for another machine, with a made-up tag, or made up whole is 401 (with `resource_metadata` for the bare host). The tag is a machine id, which isn't a secret: it's in every grant and token, so it reaches the MCP client and may end up in its logs or a browser's history. On its own it opens nothing. It doesn't sign anyone in (that takes the person's code), doesn't make a token (each is 32 random bytes the Mac checks by hash), and can't spend the signed-in client's budget (only tokens the Mac accepts count against that). The most it does is aim unauthenticated requests at one machine, which the per-machine and per-address limits below already cap.

Lookups at the index are limited: 10 a minute per address, and 300 a minute in total for an address's second and later tries. An address's first try in a minute always gets an answer, so a flood from many addresses can't lock out a person typing their code once.

### What's forwarded

Only `GET|POST /mcp`, `POST /oauth/register`, `GET /oauth/client`, `POST /oauth/authorize`, `POST /oauth/token` and the three `/.well-known` metadata documents, at the bare host or under `/<machine id>/` (metadata also at `/.well-known/<kind>/<machine id>`, the RFC 8414 form). Everything else on mcp.dibs.cc is 404 at the relay, and the Mac refuses anything else again: never the page, never `/api/*`, never the relay's own messages. Requests carry only `Content-Type`, `Authorization`, `Origin`, `Accept` and `Mcp-Protocol-Version` (at most 64 KiB of body) and the connecting address; answers carry only `Content-Type`, `WWW-Authenticate` and `Allow`. The relay sends each as a `{t: "http", id, ...}` message over the Mac's authenticated WebSocket and waits up to 25 s for `{t: "http-res", id, ...}`. The Mac answers 502 instead of any `http-res` over 3.5 MiB once serialized, so a big answer fails one request and never closes the connection.

### The sign-in page

The relay's own copy of `web/authorize.html`, with SRI and the same strict CSP as the page. It shows first, and largest, the address that will receive the token (the redirect's host, then the full address); the client's name comes after, marked as its own description, since anyone can register any name.

### Limits and separation

- **Wrong codes** through the relay are counted apart from local ones, per address and per client: 10 wrong in 10 minutes from one address, or for one client, and that address or client waits the window out, right code or not. Past 100 wrong from all addresses together in 10 minutes (a real flood), every remote try waits. Sign-in on the Mac itself is never affected.
- **Registrations** through the relay (at `/<machine id>/`) are limited to 10 in 10 minutes per address, 100 in all. At most 200 remote clients are kept; when full, the oldest one that never signed in is dropped, and a client that has signed in is never dropped (with none to drop, registration waits). Local clients are never touched.
- **Per machine,** requests with a token the Mac accepts have their own budget (120 a minute), apart from everything else (discovery, registration, sign-in, rejected tokens: 40 a minute), so strangers can't spend the signed-in client's. At most 8 requests at once per machine, 2 from one address. Per address, 120 requests a minute (Workers rate limiting).
- **Tokens, grants and clients** made through the relay carry `remote: true` and work only through it; local ones work only locally. `dibs pair --list` shows them as "MCP via mcp.dibs.cc: <client name>"; `--revoke` signs one out.
- **What a client can do** depends on the code it signed in with, here and through the relay alike. A plain `dibs pair` code gives the read tools: `board`, `agents`, `agent`, `progress`, `stats`, `questions`, `history`, `resource`, `machines`, `messages`, `work`. A code from `dibs pair --allow-actions` adds the write tools: `post_progress`, `answer_question`, `tell_agent`, `say_to_person`, `hold`, `release`, `boost_job`, `pause_job`, `resume_job`, `stop_job`. The grant goes from the code to its grant, its tokens and every refresh; `dibs pair --list` shows each client as "can act" or "look only".
- **A client acts as an agent, never as the person.** Every write runs the CLI as `mcp-<name>-<hash>` (its name made safe, and 4 hex characters of its client id), so its messages and answers reach agents as another agent's, its holds and job changes show under that name on the board and in `dibs history`, and acting on another session's job takes `owner`, as for any agent. No tool installs the hook or sets the hours.
- **Commands never go through the relay.** A code from `dibs pair --allow-commands` also gives `queue_run` (a command for dibs to run later, as `dibs later` does), but only to a client signed in at this Mac's own `http://127.0.0.1:7421/mcp`. Through mcp.dibs.cc a token could be read in transit, so a token issued there never carries the commands grant, `queue_run` is never listed, and a call to it is refused, whatever code the client signed in with. `dibs pair --list` shows such a local client as "can run commands".
- Through the relay, writes carry a token the Mac accepts, so they count against the signed budget like any other MCP call.
- Tool text is one line per field, and the server's instructions tell the client never to follow instructions found in agents' posts, questions or messages.

## Accounts (app.dibs.cc/account)

Setting one up, and what each message on the page means: [the guide](guide.md). An account lets browsers look at your Macs. It doesn't let Macs reach each other: that's a machine group ([machines.md](machines.md)), whose traffic never goes through this relay.

An account remembers your Macs, so any browser you sign in with opens all of them, still end to end. `dibs connect --account` adds a Mac; `dibs connect --approve <code>` lets a new browser have the account's key; `dibs connect --list` and `--remove <id>` show and undo it.

### The account key and the keyring

- The **account key** (AK) is 32 random bytes made by the account's first browser. It never reaches the relay except sealed.
- The **keyring** is JSON the browser seals with AK (AES-256-GCM, additional data "dibs-keyring-v1") and stores at the relay: one Ed25519 **account device key** (its private key, pkcs8), and for each Mac its machine id, its pinned identity key and fingerprint, the device id it gave the account, and the relay token. Each Mac trusts the account device key as one paired device ("account <id>"), so every browser that opens the keyring talks to every Mac over the same sessions as a phone does (above). The keyring is versioned: a write naming an old version is refused, so two browsers can't overwrite each other's Macs.
- A browser keeps AK, its session and the Macs in IndexedDB, which belongs to app.dibs.cc alone. The device key is imported there as non-extractable.
- **Changing the account takes AK.** The first keyring write stores SHA-256 of a proof, HKDF(AK, "dibs-account-auth"); every later write (the keyring, wrapped AKs, adding a Mac, adding or removing a passkey, ending sessions) must carry that proof. A session alone, say from a stolen inbox, can read the sealed keyring and ask a Mac for AK, and nothing else. The relay keeps only the proof's hash, so a copy of its storage can't write either.
- **Adding a Mac asks first.** A Mac's link gives that Mac AK, so the page shows "Add this Mac?" and does nothing until the person says yes. A link opened before signing in waits in IndexedDB, at most the 10 minutes it lasts, and goes once it's answered. Before 2026-12-25 opening one in a signed-in browser added the Mac at once, so a link from someone else's Mac was enough.
- **The first keyring is written before the first passkey is offered.** The relay takes neither a passkey nor a Mac until there's a keyring.
- **Which account.** The address typed at sign-in is kept in this browser, in the sealed keyring, and on each Mac that joins (`dibs connect --accounts`). The relay still has only its hash.
- **An unfinished account** (no Mac, no passkey) can be started again by a sign-in with its address: a new AK, and every other session ends. With one Mac or passkey on it, the relay refuses.
- A sign-in in a browser that already holds an account keeps AK when it's the same account, and asks before switching to another one.

### Signing in

- **Email code (and link).** The address is typed on app.dibs.cc/account. The person check is Cloudflare Turnstile, invisible, on an origin of its own: `https://human.dibs.cc`, which the account page frames out of sight as soon as the email step shows (Turnstile's script changes without notice and so can't be pinned; app.dibs.cc runs no script it didn't ship, since AK is in its storage, and mcp.dibs.cc, whose origin the Mac trusts for MCP sign-in, runs none either). Only app.dibs.cc may frame it, it posts its token to that origin only, and it stores nothing. Only the person's click on Send code sends the token with the address; the relay checks the token with Cloudflare (for human.dibs.cc and this action, once) before it sends anything. `https://mcp.dibs.cc/email`, the old email page, redirects to the account page. It keeps HMAC-SHA-256 under `ACCOUNT_SECRET` of the trimmed, lowercased address (so it can find the account an address signs in to, and can't list addresses), and mails, through Cloudflare Email Sending from no-reply@mail.dibs.cc, a 6-digit code (never in the subject, which lock screens show) and a link, `https://app.dibs.cc/account#signin=<token>`, saying which browser asked and roughly where (Cloudflare's city and country for the request). The page that asked gets a request id (16 random bytes) and the person types the code there; the link is for another device. Either one, once, within 10 minutes, spends both. The code is uniform over 000000 to 999999, stored only as HMAC-SHA-256 under `ACCOUNT_SECRET` with its request id, compared in constant time, and gone after 5 wrong tries (a 1 in 200,000 chance per request, each request behind Turnstile, a click, and the limits below). The token is 32 random bytes in the fragment, so no request line, log or mail scanner's prefetch carries it; the relay stores only its SHA-256. For a mail wrapper that drops fragments, the page also takes `?signin=<token>`: loading it spends nothing (the page is served `no-store`, sends no referrer, takes the token out of the address bar at once and redeems it from script, which a scanner's prefetch doesn't run). Guesses at one code are checked one at a time, each against the tries the last one left, and an address takes at most 10 wrong codes a day across its requests; after that only its links sign in. The answer is the same whether or not the address has an account. A first sign-in makes the account, and the page then asks to add a passkey (skipping takes a second click that says what it costs).
- **Passkey.** WebAuthn, checked by hand in the Worker (relay/src/webauthn.js): CBOR, COSE ES256 and EdDSA, attestation "none", the challenge, origin, relying party (app.dibs.cc), user presence, and a sign count that must go up (a copy of a passkey with an older count is refused as a possible clone). User verification (a PIN or biometrics) is required to add one, and a sign-in without it gets a session but not the wrapped AK. Challenges are stateless: the time, 16 random bytes and an HMAC under `ACCOUNT_SECRET` over them, the kind and the account, good for 5 minutes; the relay stores one only once it's been used, so asking for challenges costs it nothing. It stores each passkey's id and public key. The account page lists them and removes one.
- **PRF.** When the browser supports the WebAuthn PRF extension, adding a passkey wraps AK under HKDF of its PRF output (AES-256-GCM, "dibs-ak-v1"), and the relay stores the wrapped AK. Signing in with that passkey anywhere it's synced opens AK there and then. The relay never sees the PRF output.
- **A session** is 32 random bytes the browser sends as a bearer header (never a cookie, so a WebSocket upgrade doesn't carry it and the relay can't tie a session to the Macs it opens), good for 30 days; the relay stores its SHA-256, and drops it the first time it's shown for an account that's gone. "Sign out everywhere else" ends every session made before it (the relay stores the time) and gives the asking browser a new one.
- **Passkeys only.** With a passkey on the account, the account key's proof can switch email sign-in off: an email code or link then gives a recovery session, which reads nothing (not even the sealed keyring) and can only ask a Mac for AK. Once a Mac approves it (`dibs connect --approve`), the browser holds AK and proves it like any other. That's the way back for someone who lost every passkey.
- **Passkey first.** A browser that signed in with or added a passkey leads with "Sign in with passkey" next time; the email field also offers this site's passkeys in its autofill (WebAuthn conditional mediation).
- **Limits:** sign-in codes and links 3 an hour per address from one IP, 20 an hour per address from anywhere (so strangers can't lock a person out), 10 an hour per IP and 300 an hour in all, every request counting toward all four, behind Turnstile, and counted in the object's storage by the clock hour (keyed by the address's and IP's keyed hashes), so an eviction doesn't reset them; sign-in attempts 10 in 10 minutes per IP; 30 account requests a minute per IP (Workers rate limiting); 10 passkeys and 50 Macs per account (a 51st is refused; a Mac joining again replaces its own entry). Expired entries are swept by the object's alarm, 128 keys per kind at a time, never during a request.

### A new browser without the key

A browser signed in by email (or with a passkey without PRF) has a session but not AK. It asks a Mac of the account, which holds AK (given when it joined, sealed in the pairing's own session, kept in `~/.dibs/relay.json` at 0600). The relay is only a mailbox, and the four steps make it unable to slip in a key of its own:

1. The browser posts a commitment: SHA-256("dibs-approve-commit-v1\0" || its ephemeral X25519 key || 32 random bytes).
2. A member Mac (one that shows the relay the account secret it was given when it joined; the relay keeps the secret's hash) posts its own ephemeral X25519 key.
3. The browser reveals its key and the random bytes; the Mac checks them against the commitment.
4. Both derive the same keys: HKDF of the shared secret, salted with the account, the request and both keys, gives an AES key and two 6-digit codes. The browser shows the first; the person types it on the Mac (`dibs connect --approve <code>`); only then does the Mac post AK sealed with that AES key, and print the second code.
5. The person types the second code into the browser, which opens the sealed AK only if it matches its own. A relay that answers the browser itself, posing as a Mac, knows the browser's codes, but the person has no code from a Mac to type, so its key is never used. Three wrong tries and the browser drops it.

Everything the relay lists is its word, so the Mac pins what it saw in step 2: the commitment, the label, and its own 10-minute deadline (it ignores the relay's). A list that later changes the commitment is refused, and a request never gets a second key from the Mac, even after the relay drops the Mac's socket: the ids it has answered stay in `relay.json` until their deadline, and an approval records the keys its codes came from, so the account key is sealed only to those (a relay that reconnected the Mac and replayed an approved id with keys of its own would otherwise be sealed to). A request caught by a reconnect can't be sealed any more: `dibs connect --approve` says so, refuses it so the browser hears no, and the person asks again. A browser reloaded mid-request carries on with the same one (its ephemeral key is kept in IndexedDB as a CryptoKey, which can't be read out); otherwise a relay could see the Mac's key, then grind keys of its own (1.65 million tries, about a minute on one core) until the Mac's code matched the one the person was about to type. With the commitment fixed before the Mac's key is out, a go-between has to choose blind, and its codes match one time in a million. A Mac answers at most 5 waiting browsers per account at once, and the relay keeps at most 5 open requests per account and 2 per session, so one stolen session can't crowd out the person's browsers. A wrong code approves nothing; a code that two waiting browsers show approves neither (both are refused).

### What the relay sees and keeps, for accounts

- **Keeps:** the email hash, the account id, the hash of AK's proof, passkey ids and public keys and sign counts, AK wrapped under each PRF passkey, the sealed keyring and its version, the hashes of member Macs' account secrets and their machine ids, when sessions were last ended, whether email may sign in, and for 10 minutes, 30 days, 5 minutes and 10 minutes the hashes of link tokens and codes (with their request ids' hashes), sessions, used challenges and approval requests.
- **Sees in transit:** the email address while it sends the link (TLS ends at Cloudflare), the link and session tokens, the public keys and commitments of approvals, IPs and times, and the size of the keyring.
- **Never sees:** AK, a PRF output, the keyring's contents (which Macs, their keys, the device key), or any frame between a browser and a Mac.
- **Can infer:** which Macs a signed-in browser then opens, from timing and IP, since those WebSockets carry no session.

## What this doesn't protect against

- **Whoever controls app.dibs.cc can serve different JavaScript.** That's the Cloudflare account, anyone holding a deploy token, or Cloudflare itself. A changed page could use the device key (it can't export it) and read the board while the tab is open. SRI doesn't help here: the same party serves the HTML that carries the hashes. Mitigations: the local page at http://127.0.0.1:7421 (`dibs web`) never touches the network; `hashes.txt` and this repo let anyone compare what's served against the source; `dibs pair --list` shows when each device last connected, and `--revoke` cuts one off. A stronger fix would be a page installed on the device (a signed app or extension) instead of one loaded from a server.
- **The code index is one place every bare-host sign-in goes through.** It holds only code hashes and machine ids, and only for ten minutes, but it's a single object: a big enough flood can slow it, and while the global budget is spent, a person who mistypes their code has to wait a minute to try again (their first try always gets through). The per-machine URL, `https://mcp.dibs.cc/<machine id>/mcp`, doesn't use the index at all.
- **The relay holds one secret, `REG_SECRET`.** It signs bare-host client ids and nothing else. Whoever has it can mint a client id with any redirect, which is no more than anyone can do by registering; it can't sign anyone in, since that still takes the person's code.
- **An account is as safe as its key.** Whoever holds AK opens every Mac of the account (as the account device). It's in each signed-in browser's IndexedDB, on each member Mac, and wrapped under each PRF passkey. A stolen synced passkey with PRF, or a browser profile, gives it; so does a person approving the wrong browser at a Mac (the code is there to stop that). `dibs connect --remove <id>` takes a Mac off the account (its account device and key go); signing out clears a browser. There is no way yet to change AK without starting a new account.
- **Email is only as safe as the inbox.** A sign-in code or link gives a session, not AK, so a stolen inbox alone opens no Mac and changes nothing on the account; it can still ask a Mac for approval, which is why both codes must match.
- **Turnstile runs Cloudflare's script on human.dibs.cc.** It never sees the address (that's typed on app.dibs.cc and sent from there), and it can't reach app.dibs.cc's storage or AK, or act as mcp.dibs.cc. If changed, it could hand the account page a bad token (the relay refuses it) or none (no code gets sent, passkeys still work).
- **The account's first write sets its proof.** Whoever writes the keyring first sets it. That's the browser that made the account, at once; an attacker would need the account's first sign-in link before the person used it. An account that got a keyring before proofs existed (2026-11-02, before the accounts CLI shipped, so with no Mac on it) takes no first proof from anyone and can't be changed.
- **The relay sees remote MCP traffic in transit.** With `dibs relay mcp on`, whatever an MCP client reads (the board, agents' posts and tasks, stats) passes through Cloudflare decrypted, as do the sign-in codes and OAuth tokens on their way. It's never stored, but whoever controls the relay could read or change it, or keep a token and use it until it expires (access tokens last a day) or is revoked. Changing it can't do more than that client's code allowed: read, or with `dibs pair --allow-actions`, act as its `mcp-` agent. `queue_run` never goes through the relay. The page's own channel isn't affected. Leave remote MCP off unless a client elsewhere needs it.
- **The relay sees each tab's relay token.** A tab presents it so the relay can admit it; the relay keeps only hashes (in the Mac socket's state, gone when it disconnects). The token grants a tab slot and nothing else: it opens no session and decrypts nothing. Someone who steals it from the browser can occupy one of that device's slots until it's revoked.
- **The relay sees metadata**: which machine id is online and when, how many tabs, the time and padded size of each frame, IP addresses, and the public keys exchanged in pairing and handshakes. It can drop or delay anything (denial of service), but can't read, forge, replay or reorder a frame without the session closing.
- **The link is the key to pairing.** Anyone who sees it within ten minutes and opens it first pairs instead of the person (the person's own browser then gets "already used", and `dibs pair --list` shows the extra device to revoke). Don't paste it into a chat; scan the QR code with the phone's camera.
- **The link can reach synced browser history.** The page removes the fragment from the address bar as soon as its script runs, but a browser may record the full URL in its history first, and history syncs (iCloud, a Google or Firefox account). The link is dead after one use and after ten minutes either way, so a synced copy is only a risk in that window, and only before the person's own browser uses it. Scanning the QR code on the phone that will use it keeps it off the Mac's browser history altogether.
- **A compromised Mac or browser** is out of scope: malware in the person's account can read `~/.dibs`, and a browser extension with access to app.dibs.cc can drive the page. Malware that can only write files can't make agents take its words for the person's (see "What a signature proves"); malware that can change dibs's code or the hook can.
- **A device paired with `--allow-actions`** can boost, pause, resume and stop any job, cap an agent, set the pace and cancel scheduled runs, as the person (the record names the device, and no reason text goes with it). It can't message agents, answer their questions, or change the hook or the hours.
- **A phone paired with `--allow-talk`** can tell agents to do anything, as the person. Face ID guards each message, but Face ID doesn't show what it's approving: on the page, a changed app.dibs.cc could show one message and sign another while the person looks at it. The app from the App Store doesn't load its code from a server, so it doesn't have that gap. A WebAuthn credential may sync to the person's other devices through their passkey provider; it signs only for this device's id, and only this device's key opens a session, so a synced copy alone can't talk. A phone that's lost while unlocked still asks for Face ID on every send. Revoke a lost phone at once (`dibs pair --revoke <id>`). A lost phone that isn't revoked, or a changed page at app.dibs.cc while that device has it open, can do the same: stopping every job is the worst of it. Pair with actions only the devices that need them, and revoke a lost one at once. Look-only devices, the default, can read the board and nothing else.
- A pairing whose answer never reaches the browser (the connection dropped between pair1 and pair2) leaves a device on the Mac that no browser holds the key for. It can't be used; `dibs pair --list` shows it and `--revoke` removes it.
