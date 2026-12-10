import assert from 'node:assert/strict';
import test from 'node:test';
import { activate, statusText } from '../src/vscode.mjs';

function editorHost({ initial = {}, trusted = true } = {}) {
  const values = { ...initial };
  const writes = [];
  const commands = new Map();
  const item = { show() { this.visible = true; } };
  const prompts = [];
  let onConfiguration;
  let confirmation;
  let menuAction;
  const noEvent = () => ({ dispose() {} });

  const vscode = {
    window: {
      state: { focused: false }, // Run the adapter without a real desktop or editor profile.
      activeTextEditor: { document: { languageId: 'rust', uri: { scheme: 'file', path: '/private/folder/code.rs' } } },
      createStatusBarItem: () => item,
      onDidChangeActiveTextEditor: noEvent,
      onDidChangeTextEditorSelection: noEvent,
      onDidChangeWindowState: noEvent,
      async showInformationMessage(title, options) {
        prompts.push({ title, ...options });
        return confirmation;
      },
      async showInputBox() { return 'a_0000000000001'; },
      async showQuickPick(items, options) {
        prompts.push({ ...options, items: items.map(({ label }) => label) });
        return items.find(({ label }) => label === menuAction);
      },
    },
    workspace: {
      isTrusted: trusted,
      getConfiguration() {
        return {
          inspect: key => ({ globalValue: values[key], workspaceValue: true }),
          async update(key, value, scope) {
            values[key] = value;
            writes.push({ key, value, scope });
            onConfiguration({ affectsConfiguration: name => name === 'ferrovynPresence' });
          },
        };
      },
      getWorkspaceFolder: () => ({ name: 'Private workspace' }),
      onDidChangeConfiguration(handler) { onConfiguration = handler; return noEvent(); },
      onDidChangeTextDocument: noEvent,
      onDidOpenTextDocument: noEvent,
      onDidChangeWorkspaceFolders: noEvent,
      onDidGrantWorkspaceTrust: noEvent,
    },
    commands: { registerCommand(id, callback) { commands.set(id, callback); return noEvent(); } },
    ConfigurationTarget: { Global: 1 },
    StatusBarAlignment: { Right: 2 },
  };

  return {
    writes, prompts, item,
    dispose: activate(vscode, { subscriptions: [], globalState: { get: () => false } }),
    command(action) { return commands.get(`ferrovynPresence.${action}`)(); },
    confirm(value) { confirmation = value; },
    choose(label) { menuAction = label; },
  };
}

test('native status is accessible and enabling shows the disclosure before writing user settings', async t => {
  const host = editorHost({ initial: { state: 'Editing {file}', shareFileName: true } });
  t.after(host.dispose);
  assert.equal(host.item.visible, true);
  assert.match(host.item.accessibilityInformation.label, /Off/);
  host.choose('Enable Sharing');
  await host.command('status');
  assert.match(host.prompts[0].title, /Off/);
  assert.match(host.prompts[1].detail, /Coding in Rust\nEditing code\.rs\nElapsed time/);
  assert.doesNotMatch(host.prompts[1].detail, /private|workspace/i);
  assert.deepEqual(host.writes, []);

  host.confirm('Enable Sharing');
  await host.command('enable');
  assert.deepEqual(host.writes, [
    { key: 'applicationId', value: 'a_k609b8zfk1awa', scope: 1 },
    { key: 'enabled', value: true, scope: 1 },
  ]);
});

test('a blank application ID has a recovery action and Restricted Mode blocks enable', async t => {
  const missing = editorHost({ initial: { enabled: true, applicationId: '' } });
  const restricted = editorHost({ initial: { enabled: true, applicationId: '' }, trusted: false });
  t.after(missing.dispose);
  t.after(restricted.dispose);
  await missing.command('status');
  assert.match(missing.prompts[0].title, /Application ID needed/);
  assert.ok(missing.prompts[0].items.includes('Open Presence Settings'));

  await restricted.command('enable');
  assert.match(restricted.item.tooltip, /Restricted Mode/);
  assert.match(restricted.prompts[0].title, /Trust this workspace/);
  assert.deepEqual(restricted.writes, []);
});

test('the status bar says it is connected to Ferrovyn only while sharing', () => {
  assert.equal(statusText('sharing'), '$(broadcast) Connected to Ferrovyn');
  assert.equal(statusText('connecting'), '$(sync~spin) Ferrovyn');
  assert.equal(statusText('disabled'), '$(circle-slash) Ferrovyn');
});
