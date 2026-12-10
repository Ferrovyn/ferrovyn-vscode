import { Code, normalizeAppId, Status } from '../dist/rpc.mjs';
import { buildActivity, DEFAULTS } from './activity.mjs';

const systemScheduler = { now: Date.now, set: setTimeout, clear: clearTimeout };

/** One instance owns one editor window's clocks, preview, and IPC connection. */
export class PresenceController {
  #options;
  #scheduler;
  #settings;
  #focused;
  #trusted;
  #editor;
  #client = null;
  #appId = null;
  #sent = null;
  #start = null;
  #latestInteraction;
  #idleTimer = null;
  #paused = false;
  #cleared = false;
  #disposed = false;
  #pending = new Set();
  #denied = new Set();
  #issue = null;
  #state;
  #message = '';

  constructor(options, { settings, focused, trusted, editor }) {
    this.#options = options;
    this.#scheduler = options.scheduler ?? systemScheduler;
    this.#settings = settings;
    this.#focused = focused;
    this.#trusted = trusted;
    this.#editor = editor;
    this.#latestInteraction = this.#scheduler.now();
    this.#refresh();
  }

  get state() { return this.#state; }
  get message() { return this.#message; }

  configure(settings, editor = this.#editor) {
    if (!this.#settings.enabled && settings.enabled) this.#noteInteraction();
    if (JSON.stringify(this.#settings) !== JSON.stringify(settings)) this.#issue = null;
    this.#settings = settings;
    this.#editor = editor;
    this.#refresh();
  }

  setTrust(trusted, editor = this.#editor) {
    this.#trusted = trusted;
    this.#editor = editor;
    this.#refresh();
  }

  setFocus(focused) {
    if (this.#focused === focused) return;
    this.#focused = focused;
    if (focused) this.#noteInteraction();
    this.#refresh();
  }

  setEditor(editor, { interaction = true } = {}) {
    this.#editor = editor;
    if (interaction) this.#noteInteraction();
    this.#refresh();
  }

  interact() {
    this.#noteInteraction();
    this.#refresh();
  }

  pause() {
    this.#paused = true;
    this.#refresh();
  }

  async resume() {
    const appId = normalizeAppId(this.#settings.applicationId);
    if (appId && this.#isDenied(appId)) {
      await this.#options.setDenied(appId, false);
      this.#denied.delete(appId);
    }
    if (this.#client?.status === Status.UNAVAILABLE || this.#issue) this.#stopClient();
    this.#issue = null;
    this.#paused = false;
    this.#noteInteraction();
    this.#refresh();
  }

  clear() {
    this.#cleared = true;
    this.#refresh();
  }

  async dispose() {
    this.#disposed = true;
    this.#scheduler.clear(this.#idleTimer);
    this.#stopClient();
    await Promise.all(this.#pending);
  }

  #noteInteraction() {
    if (!this.#focused) return;
    this.#latestInteraction = this.#scheduler.now();
    this.#cleared = false;
  }

  #isDenied(appId) {
    return this.#denied.has(appId) || this.#options.isDenied(appId);
  }

  #report(state, message = '') {
    if (state === this.#state && message === this.#message) return;
    this.#state = state;
    this.#message = message;
    this.#options.onChange(state, message);
  }

  #stopClient() {
    const client = this.#client;
    this.#client = null;
    this.#appId = null;
    this.#sent = null;
    this.#start = null;
    if (client) {
      const closed = client.destroy().finally(() => this.#pending.delete(closed));
      this.#pending.add(closed);
    }
  }

  #clearActivity(resetClock = true) {
    if (resetClock) this.#start = null;
    if (this.#sent === null) return;
    this.#sent = null;
    this.#client.clearActivity();
  }

  #startClient(appId) {
    const client = this.#options.createClient(appId);
    this.#appId = appId;
    this.#client = client;
    client.on('status', status => {
      if (this.#client !== client || this.#disposed) return;
      if (status === Status.DENIED) {
        this.#denied.add(appId);
        this.#options.setDenied(appId, true);
      } else if (status === Status.READY) {
        this.#issue = null;
      }
      this.#refresh();
    });
    client.on('error', error => {
      if (this.#client !== client || this.#disposed) return;
      switch (error.code) {
        case Code.UNKNOWN_APP:
          this.#report('unavailable', 'Check the Application ID and enable Rich Presence for it in Ferrovyn.');
          break;
        case Code.UNSUPPORTED_VERSION:
          this.#report('unavailable', 'Update Ferrovyn to a version that supports this extension.');
          break;
        case Code.NOT_READY:
          this.#report('connecting', 'Open Ferrovyn, sign in, and enable activity sharing.');
          break;
        case Code.DENIED:
        case Code.REVOKED:
          break;
        default:
          this.#issue = { payload: this.#sent, message: 'Ferrovyn rejected the activity. Check your settings and resume sharing.' };
          this.#clearActivity();
          this.#report('error', this.#issue.message);
      }
    });
  }

  #refresh() {
    if (this.#disposed) return;
    this.#scheduler.clear(this.#idleTimer);
    const now = this.#scheduler.now();
    const appId = normalizeAppId(this.#settings.applicationId);
    const blocked = !this.#settings.enabled ? 'disabled'
      : !this.#trusted ? 'restricted'
      : !appId ? 'missing-app'
      : this.#isDenied(appId) ? 'denied'
      : this.#paused ? 'paused'
      : null;
    if (blocked || (this.#client && this.#appId !== appId)) this.#stopClient();
    if (blocked) return this.#report(blocked);

    const minutes = Number.isInteger(this.#settings.idleMinutes) && this.#settings.idleMinutes >= 1 && this.#settings.idleMinutes <= 120
      ? this.#settings.idleMinutes : DEFAULTS.idleMinutes;
    const remaining = this.#latestInteraction + minutes * 60_000 - now;
    const inactive = !this.#focused && this.#settings.clearWhenUnfocused ? 'unfocused'
      : this.#cleared ? 'cleared'
      : !this.#editor ? 'no-editor'
      : remaining <= 0 ? 'idle'
      : null;

    if (inactive && !this.#client) return this.#report(inactive);
    if (!this.#client) this.#startClient(appId);
    const { status } = this.#client;
    if (status !== Status.READY || inactive) this.#clearActivity(Boolean(inactive));

    // Keep the consent connection when focus moves to Ferrovyn to answer its prompt.
    if (status === Status.WAITING_FOR_USER) return this.#report('approval');
    if (status === Status.UNAVAILABLE) {
      return this.#report('unavailable', this.#state === 'unavailable' ? this.#message : '');
    }
    if (inactive) return this.#report(inactive);
    this.#idleTimer = this.#scheduler.set(() => this.#refresh(), remaining);
    if (status !== Status.READY) {
      return this.#report('connecting', this.#state === 'connecting' ? this.#message : '');
    }

    this.#start ??= now;
    try {
      const activity = buildActivity(this.#editor, this.#settings, this.#start);
      // Only retry a rejected payload after its settings or editor metadata change.
      const signature = JSON.stringify({ ...activity, timestamps: undefined });
      if (this.#issue?.payload === signature) return this.#report('error', this.#issue.message);
      if (signature !== this.#sent) {
        this.#client.setActivity(activity);
        this.#sent = signature;
      }
      this.#issue = null;
    } catch (error) {
      this.#clearActivity();
      return this.#report('error', error.message);
    }
    this.#report('sharing');
  }
}
