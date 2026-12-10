// Ferrovyn Rich Presence for JavaScript and TypeScript (Node.js 18+, Electron).
// MIT licensed. Docs: https://ferrovyn.com/developers/docs/rich-presence/
//
// Your game talks to the Ferrovyn desktop app on the same computer over a
// named pipe (Windows) or a Unix socket (macOS, Linux). No token, password or
// secret: only your Application ID, which is public. The player decides
// whether your game may show activity and who sees it; your game never learns
// who they are.
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { join } from 'node:path';

export const VERSION = '1.0.0';
/** IPC protocol version (crates/rpc/src/protocol.rs). */
export const PROTOCOL_VERSION = 1;

const MAX_FRAME = 16 * 1024;
const ENDPOINTS = 10;
const PING_EVERY = 15_000;
const MIN_GAP = 1_000;
const MAX_BACKOFF = 30_000;

/** Error codes the desktop app sends. */
export const Code = Object.freeze({
  BAD_FRAME: 4000, UNSUPPORTED_VERSION: 4001, NOT_READY: 4002, DENIED: 4003, UNKNOWN_APP: 4004,
  INVALID_ACTIVITY: 4005, RATE_LIMITED: 4006, SCOPE_NOT_GRANTED: 4007, REVOKED: 4008,
});

/** Where the connection is (same values as the C SDK's FERROVYN_RPC_STATUS_*). */
export const Status = Object.freeze({
  CONNECTING: 'connecting', // looking for Ferrovyn; retries by itself
  WAITING_FOR_USER: 'waiting_for_user', // Ferrovyn is asking the player
  READY: 'ready', // activities are shown (if the player shares activity at all)
  DENIED: 'denied', // the player said no or revoked it; not retried
  UNAVAILABLE: 'unavailable', // unknown Application ID or Rich Presence is off; see lastError
  CLOSED: 'closed', // destroy() was called
});

export class RichPresenceError extends Error {
  constructor(message, code = 0) { super(message); this.name = 'RichPresenceError'; this.code = code; }
}

// ───────── checks (the same rules as Ferrovyn, so mistakes show up at once) ─────────
const LIMITS = Object.freeze({ text: 128, buttons: 2, buttonLabel: 32, url: 512, party: 1000, assetKey: 32 });
const KINDS = ['playing', 'listening', 'watching', 'competing'];
const YEAR_MS = 366 * 86_400_000;
const B32 = '0123456789abcdefghjkmnpqrstvwxyz';
// Control characters and ones that hide or reorder text.
const sneaky = (n) => n <= 0x1f || (n >= 0x7f && n <= 0x9f) || n === 0x200b || n === 0x200e || n === 0x200f || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || n === 0xfeff;

/** `a_` and 13 letters or digits (case and look-alikes forgiven), or null. */
export function normalizeAppId(id) {
  const s = String(id ?? '').trim().toLowerCase();
  if (!s.startsWith('a_') || s.length !== 15) return null;
  let out = 'a_';
  for (let c of s.slice(2)) {
    c = c === 'i' || c === 'l' ? '1' : c === 'o' ? '0' : c;
    if (!B32.includes(c)) return null;
    out += c;
  }
  return out;
}

function clean(s, max) {
  const t = [...[...String(s ?? '')].filter((c) => !sneaky(c.codePointAt(0))).join('').trim()];
  return t.slice(0, max).join('').trimEnd();
}

/** An https:// link with a real host name (no credentials, IP address or spaces). */
export function httpsUrlOk(u) {
  if (typeof u !== 'string' || u.length > LIMITS.url || /[^\x21-\x7e]/.test(u) || !/^https:\/\//i.test(u)) return false;
  const authority = u.slice(8).split(/[/?#]/)[0];
  if (/[@\\[\]]/.test(authority)) return false;
  let host = authority;
  const colon = authority.lastIndexOf(':');
  if (colon >= 0) {
    const port = authority.slice(colon + 1);
    if (!/^\d{1,5}$/.test(port)) return false;
    host = authority.slice(0, colon);
  }
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((l) => /^[a-z0-9-]{1,63}$/i.test(l) && !l.startsWith('-') && !l.endsWith('-')) && !/^\d+$/.test(labels.at(-1));
}

const ms = (v, what) => {
  if (v == null) return null;
  const n = v instanceof Date ? v.getTime() : Number(v);
  if (!Number.isFinite(n)) throw new RichPresenceError(`${what} must be a Date or Unix time in milliseconds`);
  return Math.round(n);
};
function imageKey(k) {
  if (k == null || String(k).trim() === '') return null;
  const key = String(k).trim().toLowerCase();
  if (!new RegExp(`^[a-z0-9_-]{1,${LIMITS.assetKey}}$`).test(key)) throw new RichPresenceError(`"${key}" isn't a valid asset key (a-z, 0-9, _ and -, up to ${LIMITS.assetKey})`, Code.INVALID_ACTIVITY);
  return key;
}

/**
 * Check an activity and return the tidy object that's sent. Throws
 * RichPresenceError (code 4005) with a readable message when a rule is broken.
 */
export function checkActivity(a, now = Date.now()) {
  if (!a || typeof a !== 'object') throw new RichPresenceError('An activity is an object', Code.INVALID_ACTIVITY);
  const bad = (m) => { throw new RichPresenceError(m, Code.INVALID_ACTIVITY); };
  const type = a.type ?? 'playing';
  if (!KINDS.includes(type)) bad(`type must be one of ${KINDS.join(', ')}`);
  const out = { type, details: clean(a.details, LIMITS.text), state: clean(a.state, LIMITS.text) };

  if (a.timestamps) {
    const start = ms(a.timestamps.start, 'timestamps.start');
    const end = ms(a.timestamps.end, 'timestamps.end');
    for (const v of [start, end]) if (v != null && Math.abs(v - now) > YEAR_MS) bad('Timestamps must be Unix time in milliseconds, within a year of now');
    if (start != null && end != null && end <= start) bad('The end time must be after the start time');
    if (start != null || end != null) out.timestamps = { start, end };
  }
  if (a.assets) {
    const large = imageKey(a.assets.large_image);
    const small = imageKey(a.assets.small_image);
    const text = (t) => { const c = clean(t, LIMITS.text); return c || null; };
    if (large || small) {
      out.assets = { large_image: large, large_text: large ? text(a.assets.large_text) : null, small_image: small, small_text: small ? text(a.assets.small_text) : null };
    }
  }
  if (a.party) {
    const size = Number(a.party.size), max = Number(a.party.max);
    if (!Number.isInteger(size) || !Number.isInteger(max) || size < 1 || size > max || max > LIMITS.party) bad(`Party size must be between 1 and its maximum (at most ${LIMITS.party})`);
    out.party = { size, max };
  }
  const buttons = a.buttons ?? [];
  if (!Array.isArray(buttons)) bad('buttons is a list');
  if (buttons.length > LIMITS.buttons) bad(`An activity can have up to ${LIMITS.buttons} buttons`);
  out.buttons = buttons.map((b) => {
    const label = clean(b?.label, LIMITS.buttonLabel);
    if (!label) bad('A button needs a label');
    const url = String(b?.url ?? '').trim();
    if (!httpsUrlOk(url)) bad(`Button links must be https:// addresses (got ${JSON.stringify(clean(url, 64))})`);
    return { label, url };
  });
  return out;
}

// ───────── transport ─────────
/** The endpoint base name (FERROVYN_IPC_NAME overrides it for development builds). */
function baseName() {
  const n = process.env.FERROVYN_IPC_NAME;
  return n && /^[A-Za-z0-9-]{1,64}$/.test(n) ? n : 'ferrovyn-ipc';
}
/** Every path to try, in order. */
export function endpointPaths() {
  const base = baseName();
  const out = [];
  for (let n = 0; n < ENDPOINTS; n++) {
    if (process.platform === 'win32') out.push(`\\\\.\\pipe\\${base}-${n}`);
    else {
      const dirs = [process.env.XDG_RUNTIME_DIR, process.env.TMPDIR].filter(Boolean);
      dirs.push(`/tmp/ferrovyn-${process.getuid?.() ?? 0}`);
      for (const d of dirs) out.push(join(d, `${base}-${n}`));
    }
  }
  return out;
}

function connectFirst(paths) {
  return new Promise((resolve, reject) => {
    let i = 0;
    const next = () => {
      if (i >= paths.length) return reject(new RichPresenceError('Ferrovyn isn’t running'));
      const sock = net.connect(paths[i++]);
      const fail = () => { sock.destroy(); next(); };
      sock.once('error', fail);
      sock.once('connect', () => { sock.off('error', fail); resolve(sock); });
    };
    next();
  });
}

const frame = (msg) => {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
};

// ───────── the client ─────────
/**
 * A Rich Presence connection for one application. Calls return at once; the
 * client connects (and reconnects when Ferrovyn starts later or restarts),
 * waits for the player's answer, sends the newest activity at most once a
 * second and keeps the connection alive.
 *
 * Events: 'status' (status, lastError), 'ready', 'denied', 'error' (RichPresenceError).
 */
export class RichPresence extends EventEmitter {
  #appId; #scopes; #status = Status.CONNECTING; #lastError = null;
  #desired = null; #generation = 0; #sentGen = null; #lastSend = 0;
  #sock = null; #buf = Buffer.alloc(0); #inflight = false; #nonce = 0;
  #timer = null; #pingTimer = null; #backoff = 1000; #closing = false; #closed = null;

  /**
   * @param {string} appId  Your Application ID from the Developer Portal (a_…).
   * @param {{ scopes?: string[] }} [options]  Extra permissions (reserved: 'join', 'invite').
   */
  constructor(appId, options = {}) {
    super();
    const id = normalizeAppId(appId);
    if (!id) throw new RichPresenceError('Invalid Application ID (it looks like a_ and 13 letters or digits)');
    this.#appId = id;
    this.#scopes = [...(options.scopes ?? [])];
    this.on('error', () => {}); // errors are also in lastError; don't crash when nobody listens
    queueMicrotask(() => this.#connect());
  }

  get appId() { return this.#appId; }
  get status() { return this.#status; }
  /** The newest error from Ferrovyn or from checking an activity, if any. */
  get lastError() { return this.#lastError; }

  /**
   * Show this activity, replacing the previous one. Checked here with
   * Ferrovyn's rules; throws RichPresenceError if one is broken. The name
   * shown ("Playing Starfall") always comes from your application.
   */
  setActivity(activity) {
    let checked;
    try { checked = checkActivity(activity); } catch (e) { this.#lastError = e.message; throw e; }
    this.#desired = checked;
    this.#generation++;
    this.#lastError = null;
    this.#pump();
  }

  /** Stop showing an activity. */
  clearActivity() {
    this.#desired = null;
    this.#generation++;
    this.#pump();
  }

  /**
   * Clear the activity and close. Resolves once Ferrovyn has heard it, or
   * after `wait` ms. Closing the game's process also clears it.
   */
  destroy({ wait = 1000 } = {}) {
    if (this.#closed) return this.#closed;
    this.#closing = true;
    clearTimeout(this.#timer);
    this.#closed = new Promise((resolve) => {
      const finish = () => { this.#sock?.destroy(); this.#sock = null; this.#setStatus(Status.CLOSED); clearTimeout(t); resolve(); };
      const t = setTimeout(finish, wait);
      if (this.#sock && this.#status === Status.READY && this.#sentGen !== null && this.#desired !== null) {
        this.#once = finish;
        this.#send({ cmd: 'clear_activity', nonce: String(++this.#nonce) });
      } else finish();
    });
    return this.#closed;
  }

  #once = null;

  #setStatus(s) {
    if (this.#status === s) return;
    this.#status = s;
    this.emit('status', s, this.#lastError);
    if (s === Status.READY) this.emit('ready');
    if (s === Status.DENIED) this.emit('denied');
  }

  async #connect() {
    if (this.#closing) return;
    let sock;
    try { sock = await connectFirst(endpointPaths()); } catch { return this.#retry(); }
    if (this.#closing) { sock.destroy(); return; }
    this.#backoff = 1000;
    this.#sock = sock;
    this.#buf = Buffer.alloc(0);
    this.#inflight = false;
    this.#sentGen = null;
    sock.on('data', (d) => this.#onData(d));
    sock.on('close', () => this.#onClose(sock));
    sock.on('error', () => {});
    this.#send({ cmd: 'hello', v: PROTOCOL_VERSION, app_id: this.#appId, scopes: this.#scopes.length ? this.#scopes : undefined, sdk: `ferrovyn-rpc-js/${VERSION}`, nonce: 'hello' });
  }

  #retry() {
    if (this.#closing) return;
    this.#setStatus(Status.CONNECTING);
    this.#timer = setTimeout(() => this.#connect(), this.#backoff);
    this.#backoff = Math.min(this.#backoff * 2, MAX_BACKOFF);
  }

  #onClose(sock) {
    if (sock !== this.#sock) return;
    this.#sock = null;
    clearTimeout(this.#pingTimer);
    if (this.#once) { const f = this.#once; this.#once = null; f(); return; }
    if (this.#closing || this.#status === Status.DENIED || this.#status === Status.UNAVAILABLE) return;
    this.#retry();
  }

  #send(msg) {
    this.#inflight = true;
    this.#sock?.write(frame(msg));
  }

  #onData(d) {
    this.#buf = Buffer.concat([this.#buf, d]);
    while (this.#buf.length >= 4) {
      const len = this.#buf.readUInt32LE(0);
      if (len > MAX_FRAME) { this.#sock?.destroy(); return; }
      if (this.#buf.length < 4 + len) return;
      const body = this.#buf.subarray(4, 4 + len);
      this.#buf = this.#buf.subarray(4 + len);
      let ev;
      try { ev = JSON.parse(body.toString('utf8')); } catch { continue; }
      this.#onEvent(ev);
    }
  }

  #onEvent(ev) {
    switch (ev.evt) {
      case 'waiting': this.#setStatus(Status.WAITING_FOR_USER); return; // not an answer
      case 'ready':
        this.#inflight = false;
        this.#setStatus(Status.READY);
        break;
      case 'error': {
        this.#inflight = false;
        this.#lastError = ev.message;
        const err = new RichPresenceError(ev.message, ev.code);
        if (ev.code === Code.DENIED || ev.code === Code.REVOKED) { this.#setStatus(Status.DENIED); this.emit('error', err); this.#sock?.destroy(); return; }
        if (ev.code === Code.UNKNOWN_APP || ev.code === Code.UNSUPPORTED_VERSION) { this.#setStatus(Status.UNAVAILABLE); this.emit('error', err); this.#sock?.destroy(); return; }
        this.emit('error', err);
        if (this.#status !== Status.READY) { this.#sock?.destroy(); return; }
        break;
      }
      default: this.#inflight = false; // ok, pong
    }
    if (this.#once) { const f = this.#once; this.#once = null; f(); return; }
    this.#pump();
  }

  /** Send the newest activity if it changed (at most once a second), else ping when idle. */
  #pump() {
    clearTimeout(this.#pingTimer);
    if (!this.#sock || this.#status !== Status.READY || this.#inflight || this.#closing) return;
    const wanted = this.#sentGen !== this.#generation && !(this.#sentGen === null && this.#desired === null);
    if (wanted) {
      const wait = MIN_GAP - (Date.now() - this.#lastSend);
      if (wait > 0) { this.#pingTimer = setTimeout(() => this.#pump(), wait); return; }
      this.#sentGen = this.#generation;
      this.#lastSend = Date.now();
      const nonce = String(++this.#nonce);
      this.#send(this.#desired ? { cmd: 'set_activity', activity: this.#desired, nonce } : { cmd: 'clear_activity', nonce });
      return;
    }
    this.#pingTimer = setTimeout(() => { if (this.#sock && !this.#inflight) this.#send({ cmd: 'ping', nonce: String(++this.#nonce) }); }, PING_EVERY);
  }
}

export default RichPresence;
