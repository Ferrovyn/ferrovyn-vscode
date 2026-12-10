# Ferrovyn Coding Presence for VS Code

Share the language in your active editor and the time you’ve been coding with people who can see your activity in Ferrovyn. The extension runs in the local desktop VS Code extension host, including when you edit files in a Remote SSH, WSL, or Dev Container workspace. It uses the Ferrovyn desktop app on the same machine and requires a trusted workspace.

## Enable sharing

1. Open **Ferrovyn Presence: Enable Sharing** from the Command Palette. Enter the public Application ID of a Ferrovyn application with Rich Presence enabled when prompted.
2. Review the activity preview and choose **Enable Sharing**. Open the Ferrovyn desktop app, sign in, turn on account activity sharing, and approve the app when prompted.
3. Return to VS Code and open a text editor. The Ferrovyn status-bar item opens a menu with connection status, a preview, and controls.

The Application ID defaults to blank pending registration of the official coding presence app. For local review, use a registered test application. Older Ferrovyn clients can display a **Playing [application name]** headline above the coding details.

## Customize activity

Open **Ferrovyn Presence: Show Status**, then **Open Presence Settings**. Settings apply to the local user. Coding presence starts off, and you can turn it off again under **Enabled**.

| Setting | Default and behavior |
| --- | --- |
| Details | `Coding in {language}`. The first line of text. |
| State | Blank. An optional second line, such as `Editing {file}`. |
| Share Project Name | Off. Allows `{project}` to show the active workspace folder’s name. |
| Share File Name | Off. Allows `{file}` to show the file’s basename, including its extension. |
| Large Image Key, Small Image Key | Blank. Enter artwork keys uploaded for this Application ID in Ferrovyn’s Developer Portal. |
| Show Elapsed | On. Shows elapsed time for the current coding session. |
| Idle Minutes | Five minutes. Sets when an inactive editor’s activity clears. |
| Clear When Unfocused | Off. Activity stays while you use other apps, until the idle time runs out. Turn it on to clear activity as soon as you switch away from VS Code. |

A details or state line is omitted when any value it uses is hidden or unavailable. For example, `Editing {file}` is omitted until file sharing is enabled and you open a saved file. Use **Preview Activity** before sharing. The extension takes the editor’s language ID and optionally the folder and file names. Source text, full paths, repository URLs, and branch names stay private. Your Ferrovyn account settings control activity visibility.

Activity clears when the editor goes idle, or when the window loses focus if **Clear When Unfocused** is on. **Clear Activity** clears the current session until your next editor interaction or return to the window. **Pause Sharing** stays in effect for the current window until **Resume Sharing** or a reload. The extension reconnects if the Ferrovyn desktop app has stopped. After a permission denial or revocation, check the app permission in Ferrovyn and use **Resume Sharing** to retry manually.

## Build and validate

From the repository root, run `npm test` for formatting and privacy tests, controller tests, and isolated IPC transport tests. The source uses JavaScript modules and a CommonJS VS Code entry point. `npm run build` copies the vendored Ferrovyn SDK in `vendor/ferrovyn-rpc/` and its MIT license into `dist/`, so the package has no runtime dependencies. Run `npm run package:vsix` to create `dist/ferrovyn-coding-presence.vsix` using Microsoft’s packager.

Run `npm run build`, then start an Extension Development Host with `code --extensionDevelopmentPath="<absolute path to this repository>"`. Use a test Application ID and a trusted workspace for the following checks.

- With default settings, confirm the Ferrovyn status item reads **Off** and presents an enable action. Open **Enable Sharing**, inspect its disclosure, and cancel to confirm activity remains off. Verify the **Application ID needed** status by enabling in User Settings with a blank ID.
- Supply the test ID and approve in Ferrovyn. Check the status item and preview with an active editor, test two opt-ins separately, and confirm background, focus (with Clear When Unfocused on), idle, clear, and pause behavior.
- Open a second Extension Development Host window with the same Application ID. Check that clearing or closing a window leaves any activity owned by the other window intact.
- Test Restricted Mode and recover a denied application using **Resume Sharing**. Verify with a second Ferrovyn account that activity respects audience settings and Invisible mode before release.
