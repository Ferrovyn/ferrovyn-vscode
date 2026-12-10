import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import { endpointPaths, RichPresence } from '../dist/rpc.mjs';
import { DEFAULTS } from '../src/activity.mjs';
import { PresenceController } from '../src/presence.mjs';

const settings = { ...DEFAULTS, enabled: true, applicationId: 'a_0000000000001', clearWhenUnfocused: true };

async function until(done) {
  const deadline = Date.now() + 4_000;
  while (!done()) {
    assert.ok(Date.now() < deadline, 'expected IPC state was not reached');
    await wait(10);
  }
}

async function isolatedHost(t, { autoApprove = true } = {}) {
  const oldName = process.env.FERROVYN_IPC_NAME;
  const oldRuntime = process.env.XDG_RUNTIME_DIR;
  const runtime = process.platform === 'win32' ? null : await mkdtemp(join(tmpdir(), 'fvp-'));
  process.env.FERROVYN_IPC_NAME = `ferrovyn-vscode-test-${randomUUID()}`;
  if (runtime) process.env.XDG_RUNTIME_DIR = runtime;

  const connections = [];
  const denied = new Set();
  const controllers = [];
  const path = endpointPaths()[0];
  const activity = new Map();
  const send = (socket, event) => {
    const message = Buffer.from(JSON.stringify(event));
    const size = Buffer.alloc(4);
    size.writeUInt32LE(message.length);
    socket.write(Buffer.concat([size, message]));
  };

  const server = createServer(socket => {
    const connection = { socket, commands: [] };
    connections.push(connection);
    socket.on('error', () => {});
    socket.on('close', () => activity.delete(connection));
    let buffer = Buffer.alloc(0);
    socket.on('data', bytes => {
      buffer = Buffer.concat([buffer, bytes]);
      while (buffer.length >= 4) {
        const length = buffer.readUInt32LE(0);
        if (buffer.length < 4 + length) break;
        const command = JSON.parse(buffer.subarray(4, 4 + length).toString());
        buffer = buffer.subarray(4 + length);
        connection.commands.push(command);
        const { cmd, nonce } = command;
        if (cmd === 'set_activity') activity.set(connection, command.activity);
        if (cmd === 'clear_activity') activity.delete(connection);
        if (cmd === 'hello') {
          send(socket, autoApprove ? { evt: 'ready', nonce, v: 1 } : { evt: 'waiting' });
        } else {
          send(socket, { evt: cmd === 'ping' ? 'pong' : 'ok', nonce });
        }
      }
    });
  });

  t.after(async () => {
    await Promise.all(controllers.map(controller => controller.dispose()));
    for (const { socket } of connections) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (oldName === undefined) delete process.env.FERROVYN_IPC_NAME;
    else process.env.FERROVYN_IPC_NAME = oldName;
    if (oldRuntime === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = oldRuntime;
    if (runtime) await rmdir(runtime);
  });

  return {
    activity, connections,
    start: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    }),
    send: (connection, event) => send(connection.socket, event),
    window(languageId) {
      const controller = new PresenceController({
        createClient: appId => new RichPresence(appId),
        onChange() {},
        isDenied: appId => denied.has(appId),
        setDenied(appId, value) {
          if (value) denied.add(appId);
          else denied.delete(appId);
        },
      }, { settings, focused: true, trusted: true, editor: { languageId } });
      controllers.push(controller);
      return controller;
    },
  };
}

test('the bundled SDK recovers from an absent desktop and reconnects after a dropped socket', async t => {
  const host = await isolatedHost(t);
  const editor = host.window('rust');
  assert.equal(editor.state, 'connecting');
  await wait(100);
  await host.start();
  await until(() => host.activity.size === 1);
  const initialStart = host.activity.get(host.connections[0]).timestamps.start;

  host.connections[0].socket.destroy();
  await until(() => editor.state === 'connecting');
  editor.setEditor({ languageId: 'python' });
  await until(() => host.connections.length === 2 && host.activity.size === 1);
  const reopened = host.activity.get(host.connections[1]);
  assert.equal(reopened.details, 'Coding in Python');
  assert.equal(reopened.timestamps.start, initialStart);
});

test('the wire waits for approval, clears only its own connection, and stops on revocation', async t => {
  const host = await isolatedHost(t, { autoApprove: false });
  await host.start();
  const first = host.window('rust');
  const second = host.window('python');
  await until(() => first.state === 'approval' && second.state === 'approval');
  const [a, b] = host.connections;
  assert.deepEqual(a.commands.map(value => value.cmd), ['hello']);
  assert.deepEqual(b.commands.map(value => value.cmd), ['hello']);
  assert.equal(a.commands[0].app_id, settings.applicationId);
  first.setFocus(false);
  for (const connection of [a, b]) host.send(connection, { evt: 'ready', v: 1, nonce: 'hello' });
  await until(() => host.activity.size === 1);
  assert.equal(host.activity.get(b).details, 'Coding in Python');

  first.setFocus(true);
  await until(() => host.activity.size === 2);
  first.setFocus(false);
  await until(() => a.commands.some(value => value.cmd === 'clear_activity'));
  assert.deepEqual([...host.activity.keys()], [b]);

  await first.dispose();
  assert.deepEqual([...host.activity.keys()], [b]);
  host.send(b, { evt: 'error', code: 4008, message: 'revoked' });
  await until(() => second.state === 'denied' && host.activity.size === 0);
  second.setFocus(false);
  second.setFocus(true);
  second.interact();
  await wait(1_100);
  assert.equal(host.connections.length, 2);
});
