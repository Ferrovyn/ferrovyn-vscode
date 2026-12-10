import assert from 'node:assert/strict';
import test from 'node:test';
import { buildActivity, DEFAULTS, editorSnapshot, readUserSettings } from '../src/activity.mjs';

const start = 1_796_856_600_000;
const editor = {
  languageId: 'typescriptreact',
  projectName: 'Private project',
  fileName: 'Secret.tsx',
};

test('default activity sends only a language, compatibility kind, and elapsed start', () => {
  assert.deepEqual(buildActivity(editor, DEFAULTS, start), {
    type: 'playing',
    details: 'Coding in TypeScript React',
    state: '',
    timestamps: { start },
  });
});

test('templates require separate permission for each sensitive value', () => {
  const config = { ...DEFAULTS, details: '{language} in {project}', state: 'Editing {file}' };
  assert.equal(buildActivity(editor, config, start).details, '');
  assert.equal(buildActivity(editor, config, start).state, '');

  const project = buildActivity(editor, { ...config, shareProjectName: true }, start);
  assert.equal(project.details, 'TypeScript React in Private project');
  assert.equal(project.state, '');
  assert.doesNotMatch(JSON.stringify(project), /Secret/);

  const file = buildActivity(editor, { ...config, shareFileName: true }, start);
  assert.equal(file.details, '');
  assert.equal(file.state, 'Editing Secret.tsx');
  assert.doesNotMatch(JSON.stringify(file), /Private/);
});

test('only basenames leave the editor API and document contents are never read', () => {
  const uri = { scheme: 'vscode-remote', path: '/private/root/folder/selected.tsx' };
  const document = { uri, languageId: 'typescriptreact', getText() { throw Error('read source'); } };
  let lookups = 0;
  const workspace = { getWorkspaceFolder(value) {
    assert.equal(value, uri);
    lookups++;
    return { name: 'Nested folder' };
  } };
  assert.deepEqual(editorSnapshot({ document }, workspace, DEFAULTS), { languageId: 'typescriptreact' });
  assert.equal(lookups, 0);
  assert.deepEqual(editorSnapshot({ document }, workspace, { shareProjectName: true, shareFileName: true }), {
    languageId: 'typescriptreact', projectName: 'Nested folder', fileName: 'selected.tsx',
  });
  assert.equal(lookups, 1);
  assert.equal(editorSnapshot({ document: { ...document, uri: { ...uri, scheme: 'output' } } }, workspace, DEFAULTS), null);
});

test('rejects path and URL templates and omits unsafe names', () => {
  assert.throws(() => buildActivity(editor, { ...DEFAULTS, details: 'Working in C:\\private\\folder' }, start), /paths/i);
  assert.throws(() => buildActivity(editor, { ...DEFAULTS, state: 'Working in /private/folder' }, start), /paths/i);
  assert.throws(() => buildActivity(editor, { ...DEFAULTS, state: 'https://example.com' }, start), /paths/i);
  assert.throws(() => buildActivity(editor, { ...DEFAULTS, state: '{branch}' }, start), /template/i);
  const payload = buildActivity({ ...editor, projectName: '/private/path', fileName: 'C:\\private\\a.tsx' }, {
    ...DEFAULTS, shareProjectName: true, shareFileName: true, details: '{project}', state: '{file}',
  }, start);
  assert.equal(payload.details, '');
  assert.equal(payload.state, '');
});

test('valid registered-key settings use canonical SDK fields and elapsed time is optional', () => {
  const config = { ...DEFAULTS, showElapsed: false, largeImageKey: ' vscode ', smallImageKey: 'rust-lang' };
  const result = buildActivity({ languageId: 'rust' }, config, start);
  assert.deepEqual(result.assets, { large_image: 'vscode', small_image: 'rust-lang' });
  assert.equal(result.timestamps, undefined);
  assert.throws(() => buildActivity(editor, { ...config, smallImageKey: 'https://example.com/a.png' }, start), /artwork/i);
});

test('repository, folder and language-scoped settings cannot change sharing or payloads', () => {
  const values = {
    enabled: { workspaceValue: true },
    applicationId: { workspaceFolderValue: 'a_0000000000001' },
    shareProjectName: { globalValue: false, workspaceValue: true },
    shareFileName: { globalLanguageValue: true, workspaceLanguageValue: true },
    details: { globalValue: 'Building {language}', workspaceValue: 'Leak {file}' },
    state: { workspaceValue: 'Leak {project}' },
  };
  const actual = readUserSettings({ inspect: key => values[key] });
  assert.deepEqual(actual, { ...DEFAULTS, details: 'Building {language}' });
});
