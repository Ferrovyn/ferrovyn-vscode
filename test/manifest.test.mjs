import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { DEFAULTS } from '../src/activity.mjs';

const read = file => readFile(new URL(file, import.meta.url), 'utf8');

test('the manifest keeps settings user-wide, activates locally, and packages the runtime SDK', async () => {
  const manifest = JSON.parse(await read('../package.json'));
  assert.deepEqual(manifest.extensionKind, ['ui']);
  assert.equal(manifest.browser, undefined);
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, 'limited');
  assert.equal(manifest.dependencies, undefined);
  assert.ok(manifest.files.includes('dist/rpc.mjs'));
  assert.ok(manifest.files.includes('dist/rpc-LICENSE'));
  assert.equal(await read('../dist/rpc.mjs'), await read('../vendor/ferrovyn-rpc/index.js'));
  for (const [key, value] of Object.entries(DEFAULTS)) {
    const property = manifest.contributes.configuration.properties[`ferrovynPresence.${key}`];
    assert.equal(property.default, value);
    assert.equal(property.scope, 'application');
  }
  assert.deepEqual(manifest.contributes.commands.map(command => command.command),
    ['enable', 'pause', 'resume', 'clear', 'status'].map(action => `ferrovynPresence.${action}`));
});
