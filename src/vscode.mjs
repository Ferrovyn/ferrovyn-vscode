import { normalizeAppId, RichPresence } from '../dist/rpc.mjs';
import { buildActivity, editorSnapshot, readUserSettings } from './activity.mjs';
import { PresenceController } from './presence.mjs';

const namespace = 'ferrovynPresence';
const commandId = action => `${namespace}.${action}`;
const status = {
  disabled: ['Off', 'circle-slash', 'Enable coding presence to share your active editor.'],
  restricted: ['Restricted Mode', 'shield', 'Trust this workspace in VS Code to use coding presence.'],
  'missing-app': ['Application ID needed', 'warning', 'Set the public Application ID in your User Settings.'],
  connecting: ['Connecting', 'sync~spin', 'Looking for the Ferrovyn desktop app.'],
  approval: ['Approval needed', 'bell', 'Answer the Rich Presence permission request in Ferrovyn.'],
  sharing: ['Sharing', 'broadcast', 'Sending editor activity to Ferrovyn. Your Ferrovyn settings control who can see it.'],
  paused: ['Paused', 'debug-pause', 'Resume sharing when you are ready.'],
  cleared: ['Cleared', 'circle-slash', 'Sharing resumes when you interact with the editor.'],
  unfocused: ['Window inactive', 'circle-slash', 'Return to this VS Code window to resume sharing.'],
  idle: ['Idle', 'clock', 'Interact with the editor to resume sharing.'],
  'no-editor': ['No active editor', 'file', 'Open a text editor to share coding activity.'],
  denied: ['Permission denied', 'shield', 'Check the application permission in Ferrovyn, then resume sharing.'],
  unavailable: ['Unavailable', 'warning', 'Check the Application ID and the Ferrovyn desktop app.'],
  error: ['Activity error', 'warning', 'Check your Ferrovyn Presence settings.'],
};

/** Status bar text: says it is connected while sharing, otherwise just the brand next to the state icon. */
export function statusText(state) {
  const [, icon] = status[state];
  return state === 'sharing' ? `$(${icon}) Connected to Ferrovyn` : `$(${icon}) Ferrovyn`;
}

function previewLines(value) {
  return [
    value.details,
    value.state,
    value.timestamps && 'Elapsed time',
    value.assets?.large_image && `Large artwork key: ${value.assets.large_image}`,
    value.assets?.small_image && `Small artwork key: ${value.assets.small_image}`,
  ].filter(Boolean).join('\n') || 'Application name only';
}

/** Attach the controller to VS Code's native commands, editor events, and status bar. */
export function activate(vscode, context) {
  const { commands, window, workspace } = vscode;
  const configuration = () => workspace.getConfiguration(namespace);
  const snapshot = settings => workspace.isTrusted
    ? editorSnapshot(window.activeTextEditor, workspace, settings)
    : null;
  const denialKey = appId => `denied.${appId}`;
  let settings = readUserSettings(configuration());
  const item = window.createStatusBarItem(commandId('status'), vscode.StatusBarAlignment.Right, 10);
  item.name = 'Ferrovyn Presence';
  item.command = commandId('status');

  const controller = new PresenceController({
    createClient: appId => new RichPresence(appId),
    isDenied: appId => context.globalState.get(denialKey(appId), false),
    async setDenied(appId, value) {
      try {
        await context.globalState.update(denialKey(appId), value || undefined);
      } catch {
        void window.showWarningMessage('Ferrovyn Presence could not save the application permission state.');
      }
    },
    onChange(state, message) {
      const [label, , explanation] = status[state];
      item.text = statusText(state);
      item.tooltip = `Ferrovyn Presence · ${label}\n${message || explanation}`;
      item.accessibilityInformation = { label: `Ferrovyn Presence. ${label}. ${message || explanation}`, role: 'button' };
    },
  }, {
    settings,
    editor: snapshot(settings.enabled ? settings : {}),
    focused: window.state.focused,
    trusted: workspace.isTrusted,
  });
  item.show();

  const openSettings = () => commands.executeCommand('workbench.action.openSettings', '@ext:ferrovyn.coding-presence');
  const currentPreview = () => buildActivity(snapshot(settings) ?? { languageId: '' }, settings, Date.now());

  async function preview() {
    if (!workspace.isTrusted) return window.showInformationMessage(status.restricted[2]);
    try {
      return await window.showInformationMessage('Ferrovyn activity preview', {
        modal: true,
        detail: previewLines(currentPreview()),
      });
    } catch (error) {
      return window.showErrorMessage(error.message);
    }
  }

  async function enable() {
    if (!workspace.isTrusted) return window.showInformationMessage(status.restricted[2]);
    if (settings.enabled) return showStatus();

    let appId = settings.applicationId;
    if (!normalizeAppId(appId)) {
      appId = await window.showInputBox({
        title: 'Ferrovyn Application ID',
        prompt: 'Enter the public Application ID from the Ferrovyn Developer Portal.',
        value: appId,
        validateInput: value => normalizeAppId(value) ? undefined : 'Use a public Application ID beginning with a_.',
      });
      if (!appId) return;
    }

    let detail;
    try {
      detail = `${previewLines(currentPreview())}\n\nApprove the app in Ferrovyn to start sharing. Your Ferrovyn settings control who can see it.`;
    } catch (error) {
      return window.showErrorMessage(error.message);
    }
    const answer = await window.showInformationMessage('Enable coding presence?', { modal: true, detail }, 'Enable Sharing');
    if (answer !== 'Enable Sharing' || !workspace.isTrusted) return;
    await configuration().update('applicationId', normalizeAppId(appId), vscode.ConfigurationTarget.Global);
    await configuration().update('enabled', true, vscode.ConfigurationTarget.Global);
  }

  async function resume() {
    if (!settings.enabled) return enable();
    if (!workspace.isTrusted) return window.showInformationMessage(status.restricted[2]);
    if (!normalizeAppId(settings.applicationId)) return openSettings();
    if (controller.state === 'denied') {
      const retry = await window.showInformationMessage('Try connecting to Ferrovyn again?', {
        modal: true,
        detail: status.denied[2],
      }, 'Retry Connection');
      if (retry !== 'Retry Connection') return;
    }
    await controller.resume();
  }

  async function showStatus() {
    const state = controller.state;
    const [label, , explanation] = status[state];
    const actions = [{ label: 'Preview Activity', run: preview }];
    if (state === 'disabled') actions.push({ label: 'Enable Sharing', run: enable });
    if (['paused', 'cleared', 'idle', 'denied', 'unavailable', 'error'].includes(state)) {
      actions.push({ label: state === 'denied' ? 'Retry Connection' : 'Resume Sharing', run: resume });
    }
    if (['connecting', 'approval', 'sharing', 'unfocused', 'no-editor'].includes(state)) {
      actions.push({ label: 'Pause Sharing', run: () => controller.pause() });
    }
    if (state === 'sharing') actions.push({ label: 'Clear Activity', run: () => controller.clear() });
    actions.push({ label: 'Open Presence Settings', run: openSettings });

    const action = await window.showQuickPick(actions, {
      title: `Ferrovyn Presence · ${label}`,
      placeHolder: controller.message || explanation,
    });
    return action?.run();
  }

  const activeSnapshot = () => snapshot(settings.enabled ? settings : {});
  context.subscriptions.push(
    item,
    window.onDidChangeWindowState(({ focused }) => controller.setFocus(focused)),
    window.onDidChangeActiveTextEditor(() => controller.setEditor(activeSnapshot())),
    window.onDidChangeTextEditorSelection(event => {
      if (event.kind !== undefined && event.textEditor === window.activeTextEditor) controller.interact();
    }),
    workspace.onDidChangeTextDocument(event => {
      if (event.contentChanges.length > 0 && event.document === window.activeTextEditor?.document) controller.interact();
    }),
    workspace.onDidOpenTextDocument(document => {
      if (document === window.activeTextEditor?.document) controller.setEditor(activeSnapshot(), { interaction: false });
    }),
    workspace.onDidChangeWorkspaceFolders(() => controller.setEditor(activeSnapshot(), { interaction: false })),
    workspace.onDidGrantWorkspaceTrust(() => controller.setTrust(true, activeSnapshot())),
    workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration(namespace)) return;
      settings = readUserSettings(configuration());
      controller.configure(settings, activeSnapshot());
    }),
    commands.registerCommand(commandId('enable'), enable),
    commands.registerCommand(commandId('pause'), () => controller.pause()),
    commands.registerCommand(commandId('resume'), resume),
    commands.registerCommand(commandId('clear'), () => controller.clear()),
    commands.registerCommand(commandId('status'), showStatus),
  );

  return () => controller.dispose();
}
