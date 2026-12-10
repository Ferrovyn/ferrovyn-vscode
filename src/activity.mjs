export const DEFAULTS = Object.freeze({
  enabled: false,
  applicationId: 'a_k609b8zfk1awa', // the official Ferrovyn coding presence app
  shareProjectName: false,
  shareFileName: false,
  details: 'Coding in {language}',
  state: '',
  largeImageKey: '',
  smallImageKey: '',
  showElapsed: true,
  idleMinutes: 5,
  clearWhenUnfocused: false,
});

const CODE_DOCUMENTS = new Set(['file', 'vscode-remote', 'untitled']);
const LANGUAGE_LABELS = new Map(Object.entries({
  c: 'C',
  cpp: 'C++',
  csharp: 'C#',
  fsharp: 'F#',
  go: 'Go',
  html: 'HTML',
  javascript: 'JavaScript',
  javascriptreact: 'JavaScript React',
  json: 'JSON',
  jsonc: 'JSON with Comments',
  objectivec: 'Objective-C',
  php: 'PHP',
  plaintext: 'Plain Text',
  powershell: 'PowerShell',
  scss: 'SCSS',
  shellscript: 'Shell Script',
  sql: 'SQL',
  typescript: 'TypeScript',
  typescriptreact: 'TypeScript React',
  vb: 'Visual Basic',
  xml: 'XML',
  yaml: 'YAML',
}));

function cleanText(value) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, '').trim();
}

function languageLabel(id) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_+.#-]{0,63}$/i.test(id)) return 'a text editor';
  return LANGUAGE_LABELS.get(id) ?? id.replace(/(^|[-_])([a-z])/g, (_, separator, letter) =>
    `${separator ? ' ' : ''}${letter.toUpperCase()}`);
}

function safeName(value) {
  if (typeof value !== 'string') return '';
  const name = cleanText(value);
  return /[\\/:]/u.test(name) || name === '.' || name === '..' ? '' : name;
}

/** Keep sensitive settings in the user's configuration, even in a trusted workspace. */
export function readUserSettings(configuration) {
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => {
    const value = configuration.inspect(key)?.globalValue;
    return [key, typeof value === typeof fallback ? value : fallback];
  }));
}

/** Snapshot only the fields permitted for this editor. Source and URI authority stay in VS Code. */
export function editorSnapshot(editor, workspace, settings) {
  const document = editor?.document;
  if (!document || !CODE_DOCUMENTS.has(document.uri.scheme)) return null;

  const snapshot = { languageId: document.languageId };
  if (document.uri.scheme !== 'untitled') {
    if (settings.shareProjectName) snapshot.projectName = safeName(workspace.getWorkspaceFolder(document.uri)?.name);
    if (settings.shareFileName) snapshot.fileName = safeName(document.uri.path.split('/').at(-1));
  }
  return snapshot;
}

function renderLine(template, fields) {
  const literal = cleanText(template);
  if (/\b[a-z][a-z0-9+.-]*:\/?[/\\]|(^|[\s("'`])[/\\](?:[^\s]|$)/iu.test(literal)) {
    throw new Error('Presence text cannot include paths or URLs. Edit the Details or State template.');
  }

  let missing = false;
  const remainder = literal.replace(/\{[^{}]*\}/gu, token => {
    const key = token.slice(1, -1);
    if (!Object.hasOwn(fields, key)) throw new Error('Presence templates support {language}, {project}, and {file}.');
    if (!fields[key]) missing = true;
    return '';
  });
  if (/[{}]/u.test(remainder)) throw new Error('Check the braces in the Details or State template.');
  if (missing) return '';

  const formatted = literal.replace(/\{([^{}]*)\}/gu, (_, key) => fields[key]);
  return [...formatted].slice(0, 128).join('').trimEnd();
}

function assetKey(value) {
  const key = value.trim().toLowerCase();
  if (key && !/^[a-z0-9_-]{1,32}$/.test(key)) {
    throw new Error('Artwork must use a registered asset key of up to 32 letters, digits, underscores, or hyphens.');
  }
  return key;
}

/** Build the exact activity preview and the payload from the same privacy-filtered values. */
export function buildActivity(editor, settings, startedAt) {
  const fields = {
    language: languageLabel(editor.languageId),
    project: settings.shareProjectName ? safeName(editor.projectName) : '',
    file: settings.shareFileName ? safeName(editor.fileName) : '',
  };
  const activity = {
    type: 'playing',
    details: renderLine(settings.details, fields),
    state: renderLine(settings.state, fields),
  };
  if (settings.showElapsed) activity.timestamps = { start: startedAt };
  const large = assetKey(settings.largeImageKey);
  const small = assetKey(settings.smallImageKey);
  if (large || small) activity.assets = { ...(large && { large_image: large }), ...(small && { small_image: small }) };
  return activity;
}
