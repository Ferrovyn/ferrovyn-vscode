import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { DEFAULTS } from '../src/activity.mjs';
import { PresenceController } from '../src/presence.mjs';

const appId = 'a_0000000000001';
const otherId = 'a_0000000000002';

function harness({ settings = {}, focused = true, trusted = true, denied = new Set() } = {}) {
  const clients = [];
  const sent = new Map();
  const updates = [];
  const timers = new Map();
  let currentTime = 1_796_856_600_000;

  class Client extends EventEmitter {
    status = 'connecting';
    calls = [];

    report(status, error) {
      this.status = status;
      this.emit('status', status);
      if (error) this.emit('error', error);
    }

    setActivity(value) {
      this.calls.push(['set', value]);
      sent.set(this, value);
    }

    clearActivity() {
      this.calls.push(['clear']);
      sent.delete(this);
    }

    async destroy() {
      this.calls.push(['destroy']);
      sent.delete(this);
      this.report('closed');
    }
  }

  const scheduler = {
    now: () => currentTime,
    set(callback, delay) {
      const timer = Symbol('timer');
      timers.set(timer, { callback, deadline: currentTime + delay });
      return timer;
    },
    clear: timer => timers.delete(timer),
  };
  const options = {
    scheduler,
    createClient() {
      const client = new Client();
      clients.push(client);
      return client;
    },
    onChange: state => updates.push(state),
    isDenied: id => denied.has(id),
    setDenied(id, value) {
      if (value) denied.add(id);
      else denied.delete(id);
    },
  };
  const config = { ...DEFAULTS, enabled: true, applicationId: appId, ...settings };
  function newWindow(initial = {}) {
    return new PresenceController(options, {
      settings: config, focused, trusted, editor: { languageId: 'rust' }, ...initial,
    });
  }

  return {
    clients, sent, updates, config, denied, newWindow, controller: newWindow(),
    now: () => currentTime,
    advance(ms) {
      const target = currentTime + ms;
      while (true) {
        const next = [...timers].sort(([, left], [, right]) => left.deadline - right.deadline)[0];
        if (!next || next[1].deadline > target) break;
        const [timer, { callback, deadline }] = next;
        currentTime = deadline;
        timers.delete(timer);
        callback();
      }
      currentTime = target;
    },
  };
}

test('requires local opt-in, valid application ID, and workspace trust before connecting', () => {
  const h = harness({ settings: { enabled: false, applicationId: '' }, trusted: false });
  assert.equal(h.controller.state, 'disabled');
  h.controller.configure({ ...h.config, enabled: true });
  assert.equal(h.controller.state, 'restricted');
  h.controller.setTrust(true);
  assert.equal(h.controller.state, 'missing-app');
  assert.equal(h.clients.length, 0);
  h.controller.configure({ ...h.config, enabled: true, applicationId: appId });
  assert.equal(h.controller.state, 'connecting');
  assert.equal(h.clients.length, 1);
});

test('approval remains available when Ferrovyn gains focus and activity only sends on return', () => {
  const h = harness({ settings: { clearWhenUnfocused: true } });
  const [client] = h.clients;
  client.report('waiting_for_user');
  assert.equal(h.controller.state, 'approval');
  h.controller.setFocus(false);
  assert.equal(h.controller.state, 'approval');
  client.report('ready');
  assert.deepEqual(client.calls, []);
  assert.equal(h.controller.state, 'unfocused');
  h.controller.setFocus(true);
  assert.equal(h.controller.state, 'sharing');
  assert.equal(h.sent.get(client).details, 'Coding in Rust');
});

test('editor changes preserve elapsed time, and focus loss, idle and clear stop only this activity', () => {
  const h = harness({ settings: { clearWhenUnfocused: true } });
  const [client] = h.clients;
  client.report('ready');
  const start = h.now();
  h.advance(1_000);
  h.controller.setEditor({ languageId: 'javascript' });
  assert.equal(h.sent.get(client).details, 'Coding in JavaScript');
  assert.equal(h.sent.get(client).timestamps.start, start);
  h.controller.interact();
  h.controller.setEditor({ languageId: 'javascript', fileName: 'unused.js' });
  assert.equal(client.calls.length, 2);

  h.controller.setFocus(false);
  assert.equal(h.sent.size, 0);
  h.advance(1_000);
  h.controller.setFocus(true);
  assert.equal(h.sent.get(client).timestamps.start, h.now());
  h.advance(5 * 60_000);
  assert.equal(h.controller.state, 'idle');
  assert.equal(h.sent.size, 0);
  h.controller.interact();
  assert.equal(h.controller.state, 'sharing');

  h.controller.clear();
  assert.equal(h.controller.state, 'cleared');
  assert.equal(h.sent.size, 0);
  h.controller.interact();
  assert.equal(h.controller.state, 'sharing');
});

test('by default activity stays while VS Code is in the background, until the idle time runs out', () => {
  const h = harness();
  const [client] = h.clients;
  client.report('ready');
  const start = h.now();
  h.controller.setFocus(false);
  assert.equal(h.controller.state, 'sharing');
  assert.equal(h.sent.get(client).details, 'Coding in Rust');
  h.advance(60_000);
  h.controller.setFocus(true);
  assert.equal(h.sent.get(client).timestamps.start, start);
  h.controller.setFocus(false);
  h.advance(5 * 60_000);
  assert.equal(h.controller.state, 'idle');
  assert.equal(h.sent.size, 0);
  h.controller.setFocus(true);
  assert.equal(h.controller.state, 'sharing');
});

test('pause, trust loss, disable and shutdown close owned sockets without resurrecting activity', async () => {
  const h = harness();
  const [first] = h.clients;
  first.report('ready');
  h.controller.pause();
  h.controller.interact();
  h.controller.setFocus(false);
  h.controller.setFocus(true);
  assert.equal(h.controller.state, 'paused');
  assert.deepEqual(first.calls.map(([op]) => op), ['set', 'destroy']);
  await h.controller.resume();
  const second = h.clients[1];
  second.report('ready');
  h.controller.setTrust(false);
  assert.equal(h.controller.state, 'restricted');
  assert.equal(h.sent.size, 0);
  h.controller.setTrust(true);
  const third = h.clients[2];
  third.report('ready');
  h.controller.configure({ ...h.config, enabled: false });
  assert.equal(h.sent.size, 0);
  h.controller.configure(h.config);
  const fourth = h.clients[3];
  fourth.report('ready');
  await h.controller.dispose();
  h.controller.interact();
  assert.equal(h.sent.size, 0);
  assert.equal(h.clients.length, 4);
});

test('denial and revocation survive config, focus, and window reload until manual retry', async () => {
  const h = harness();
  const [first] = h.clients;
  first.report('denied', { code: 4003 });
  assert.equal(h.controller.state, 'denied');
  assert.ok(h.denied.has(appId));
  h.controller.configure({ ...h.config, enabled: false });
  h.controller.configure(h.config);
  const reloaded = h.newWindow();
  reloaded.setFocus(false);
  reloaded.setFocus(true);
  assert.equal(reloaded.state, 'denied');
  assert.equal(h.clients.length, 1);

  await reloaded.resume();
  const second = h.clients[1];
  assert.ok(!h.denied.has(appId));
  second.report('ready');
  second.report('denied', { code: 4008 });
  assert.equal(reloaded.state, 'denied');
  reloaded.configure({ ...h.config, applicationId: otherId });
  assert.equal(h.clients.length, 3);
});

test('reconnect sends the current editor, while unavailable configuration needs an explicit retry', async () => {
  const h = harness();
  const [client] = h.clients;
  client.report('ready');
  client.report('connecting');
  h.controller.setEditor({ languageId: 'python' });
  assert.equal(h.clients.length, 1);
  client.report('ready');
  assert.equal(h.sent.get(client).details, 'Coding in Python');
  client.report('unavailable', { code: 4004 });
  h.controller.interact();
  assert.equal(h.controller.state, 'unavailable');
  assert.equal(h.clients.length, 1);
  await h.controller.resume();
  assert.equal(h.clients.length, 2);
});

test('clearing, disabling and closing one window leave another window’s owned activity intact', async () => {
  const h = harness();
  const a = h.controller;
  const b = h.newWindow({ editor: { languageId: 'python' } });
  const [first, second] = h.clients;
  first.report('ready');
  second.report('ready');
  a.setFocus(false);
  a.clear();
  a.configure({ ...h.config, enabled: false });
  await a.dispose();
  assert.deepEqual([...h.sent], [[second, {
    type: 'playing', details: 'Coding in Python', state: '', timestamps: { start: h.now() },
  }]]);
});
