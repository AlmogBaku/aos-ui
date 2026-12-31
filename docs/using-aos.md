# Use AOS

AOS is organized around provider-owned Agents and Sessions. The selected runtime remains authoritative; the browser projects its state and keeps only local view preferences and notification delivery state.

## Choose an Agent and Session

Selecting an Agent from the roster opens its New session; its open Sessions stay one click away. Desktop layouts show Sessions as tabs. Narrow layouts place Agent and Session navigation in a focus-managed drawer: open it with the menu button or by swiping in from the left edge (the right edge in Hebrew), and swipe it back to close it.

A pinned Session is always open: it leads Open sessions and the tab strip however old it is, and never appears in History. Closing a pinned tab removes only the tab; its Open sessions row stays, and the tab returns the next time the Session is active. The pin is stored by the runtime, not the browser.

A Session that came from another platform (Buzz, WhatsApp, Slack, Telegram, Discord, or email) shows that platform's icon on its tab and History row, where the runtime reports it (Hermes and OpenClaw).

Routes use `/{agentId}/{sessionId}`. The `/en/` and `/he/` path prefixes are accepted and stripped, so bookmarked or shared locale-prefixed URLs resolve to the same route. Opening a compact route preserves the locally selected English or Hebrew preference. A route to a Session that no longer exists opens its Agent's New session, and one to a missing Agent opens the first Agent's; AOS never navigates to stale provider data.

Opening AOS at `/`, as the installed app does, returns to the Agent and Session you last used in this browser if you used AOS in the last 6 hours. Every navigation, key press, click, or tap counts as use. Otherwise it opens the first Agent's New session. A link or a notification still opens the Session it names, and a tab left open stays where it is.

Creating a Session always creates it for the selected Agent. Provider events remain attached to their originating Agent and Session even if you navigate elsewhere while work is running.

## Send and control work

Use the composer to send messages and attachments supported by the runtime. AOS
displays streaming state and provider questions or approvals in the
conversation. Stop acts on the selected native run when the runtime exposes
that operation.

With a desktop keyboard, `Enter` submits and `Shift+Enter` inserts a newline.
On a touch-primary phone or tablet, Return inserts a newline; use the visible
Send button to submit. `Command/Ctrl+Enter` also submits on every platform.
When the Session is idle, submission sends immediately and no queue is shown.
While a run is active, submission sends the message to the runtime at once, and
the runtime decides when the Agent reads it: some run it after the turn, some
at the next step of it. `Command/Ctrl+Shift+Enter` steers the active turn when
the runtime exposes text-only steering.

Messages the runtime holds appear in a tray docked above the composer, in the
runtime's order. The list is the runtime's own, so every device with the
Session open shows it, and the messages run even after you close the tab. It
also shows messages sent from elsewhere, such as Telegram. Each row offers
Remove and Steer only where the runtime can do that; see
[Messages sent during a turn](runtime-capabilities.md#messages-sent-during-a-turn).
A message the runtime cannot hold comes back to the composer, with the reason.

Stop also cancels the waiting messages, where the runtime can take them back,
and returns their text to the composer. To edit them while the turn runs on,
press Esc, press Up in an empty composer, or double-click or press Enter on a
row: those the runtime gives back come into the composer as one draft. A draft
you had written returns once that edit is sent or cleared.

## Follow runtime notices and reconnects

Hermes reports goal, loop, heartbeat, and background-process status while it
works; AOS shows each as a short notice line in the conversation, labelled by
kind. Notices are live only: they are not stored in history, so they do not
reappear after a reload.

If the connection to the gateway drops, the conversation stays on screen and a
"Reconnecting to AOS…" notice appears once the outage has lasted a few
seconds. It clears when every resumed Session has rejoined; "The AOS server is
full. Reconnecting shortly." means the gateway refused the connection for
capacity.

## Read Plans, Todos, and Subagents

- A **Plan** belongs to the assistant message that produced it. Inspect it with that message.
- **Todos** describe work in the current Session. Changing Sessions changes the Todo list.
- A **Subagent** is a nested delegated run, not a primary Agent and not an item in the Agent-management catalog. Each one shows as a row after the call that started it, and a batch forms one group that collapses once every child is done. Where the runtime gives it a Session of its own, its row answers that Session's permission requests and questions, and **View transcript** opens the child in the side panel to read only, with **Stop subagent** when it can be stopped alone. A strip above the composer lists the subagents still at work.

## Open published Artifacts

An Agent shows a file with `present_artifact` from the AOS UI tools MCP server, passing an absolute path. A card appears in the conversation. It renders:

- **PDFs** as one column of pages that scrolls, as wide as the card, with selectable text, keyboard reading (the up and down arrows, Page Up/Down, and Space scroll; the left and right arrows go to the next or previous page; Home and End jump to the first and last page), and a sidebar of the outline and pages that the Sidebar control opens
- **Images**, fitted to the card
- **Audio and video**, with a Play control; the file is read only when Play is pressed
- **Plain text**
- **Spreadsheets** (`.xlsx` and `.xls`) as a grid of each sheet's cells as Excel shows them, number formats applied and each formula's saved value (a formula saved without one, as some libraries write them, shows as the formula itself, and an error as its code, such as `#DIV/0!`), under column letters and beside row numbers; with more than one visible sheet, tabs switch between them, starting on the sheet the file was saved on (an `.xls` starts on its first). A sheet shows its first 500 rows and 100 columns, counted from A1. Nothing is recalculated, and colors, fonts, merged-cell layout, charts, and pictures are not shown
- **Word documents** (`.docx`) as their pages, with Word's fonts, colors, tables, pictures, headers, footers, and footnotes, in a sandboxed frame that runs no script from the document; the pages fit the width of the view, and Ctrl and the wheel or a trackpad pinch zoom in from there. Pages break where the document has a page or section break, or where Word last laid one out, so a document written by a program that saves no layout may show one long page. `https:` link clicks open in a new tab, a link to a place in the document goes there, and any other link does nothing. An older Word 97 `.doc` has no preview
- **Agent-written HTML** with its own scripts, in a sandboxed frame with an opaque origin that reaches no network directly and loads no outside or relative files; web storage is available in memory for the preview, and `https:` link clicks are relayed to the workspace to open in a new tab; beside its source highlighted as HTML
- **Anything else** as "No preview is available for this file."

PDFs and images zoom with a pinch, Ctrl and the wheel or a trackpad pinch, the + and - keys (0 fits again), or the zoom controls; zoomed in, they pan by scrolling. Agent HTML zooms with Ctrl and the wheel or a trackpad pinch over its frame.

The card's controls are Refresh, Download, Full screen, Open in new tab, and pip, on one row with the preview's own controls; in the side panel and in full screen, whose header names the file, the view does not repeat the name. Open in new tab appears only for a PDF, an image, audio, or video, which the browser shows itself; any other file opens there as its plain text, so read it in the card, the side panel, or full screen. Esc leaves full screen for where the view was.

A file over its kind's preview limit (64 MiB for a PDF, an image, audio, or video; 25 MiB for HTML or a Word document; 10 MiB for a spreadsheet; 2 MiB for text) shows "This file is too large to preview.", Download, and Open in new tab where the browser shows that kind, instead of a preview.

The tool's description tells the Agent to use it for every file it shows, instead of a `MEDIA:` line, and to call it again after each change to the file. One path is one Artifact however the Agent titles it: every open view of that file, in its message, in the side panel, or in full screen, re-reads it when a later call presents it again, and the inspector's Outputs list names the file once, at its latest call, under the latest title. Earlier cards stay in the conversation as history and show the current file on Refresh.

**pip** moves the view into the side panel beside the conversation, or into a drawer over the conversation on phones. The message shows a short placeholder with a control that brings the view back. Moving the view reloads it, so a PDF reopens at its first page. Only one view is in pip at a time, within a Session. Close the panel, press Escape, or use the view's own inline control to return it.

The gateway serves the file. The view reads it by calling `readServerResource` with a signed address; the gateway relays the call to the `aos-ui` server, which fetches the file from the gateway's file route server to server. The signed address is valid for about ten minutes and is renewed while the card is open. The address serves only the path the tool call named. Which paths may be served is governed by the `mcpApps.files` folder rules; see [Configuration](configuration.md) and [MCP Apps](mcp-apps.md).

**What can prevent a file from loading.** Each failure logs `app_file.refused` or `app_file.unavailable` in the gateway log. Common reasons:

- The tool's MCP server is not in `mcpApps.files.servers`, which defaults to `["aos-ui"]`.
- The runtime cannot read files (OpenCode, and OpenClaw for sandboxed or remote Sessions or guests).
- No folder is configured to serve from.
- The path is outside the folder rules or matches the built-in deny list (credential files and keys).
- The file is missing.

Hermes reads through its file API. OpenClaw reads through its Control UI media route. OpenCode cannot yet serve files; the card shows "Can't reach this file."

An Artifact from a `MEDIA:` line in the Agent's reply (Hermes and OpenClaw) appears in the conversation as an inline image, audio, or video, or as a download link for other types. Publishing the same path again lists it once in the inspector's Artifacts list, at its latest publication. Paths mentioned in prose are not published, and neither is a file a tool's result names, such as Hermes text-to-speech audio, until the Agent delivers it.

## Use MCP Apps

When an Agent calls a tool whose MCP server declares an App view, such as the AOS UI charts, maps, and stats, the view appears in the conversation, usually as soon as the call starts, and receives the call's result once it settles. It shows a loading state while the view opens, and "The app could not be shown." when the view cannot be opened. The call's request and result stay available beneath it in the compact "Used" row.

An App may ask to fill the viewport, under a header that names it; close it with the header's **Exit full screen** control, which takes focus, or with Esc while focus is outside the App. An App may send a text message into the same conversation on your behalf and may open `https` links in a new tab. It cannot navigate the workspace, open pop-ups, or submit forms. Which servers provide Apps is set in the runtime's own MCP configuration; see [MCP Apps](mcp-apps.md).

## Rename, pin, archive, delete, or mark a Session unread

Open the "…" menu on a Session row or at the top of the conversation, or right-click or long-press a Session tab or History row, to rename, pin, archive, delete, or mark unread/read the Session. Hermes, OpenClaw, and OpenCode perform rename, pin, archive, and delete; mark unread/read requires native read-state support (Hermes, and OpenClaw when its server advertises `session-unread-ack-contract`). An action the runtime does not declare stays in the menu, disabled, as "Unavailable for this runtime". Delete asks for confirmation and cannot be undone. Closing a tab offers a brief **Undo**.

Right-click or long-press a message for its own menu: **Copy** on every message; **Export as Markdown** and, when voice is configured, read-aloud on an assistant message; and, where the runtime supports editing, **Retry response** on an assistant message or **Edit message** on your own. On a touch device, **Select text** lets the next press select text in that message instead of opening the menu.

## Select a model and view context usage

When the runtime and deployment support it, the composer shows a model selector and a context-window gauge. Select a model to change the active Session's model; the gauge updates as the window fills. Reasoning-effort selection is available where the runtime reports a reasoning ladder; it is unavailable for OpenCode.

## Search conversations

Use the conversation search control to find messages in the current Session. Results highlight matching text inline.

## Use slash-command suggestions

Type `/` in the composer to see available slash commands from the runtime. Suggestions are presentation only; the runtime handles routing. `/btw <question>` asks a side question without interrupting the turn: the answer appears in a tray above the composer, **Continue in a fork** keeps it as a Session you can reply in, and **Dismiss** deletes it. Guests get no slash commands: the guest composer shows none, and the guest listener refuses a guest message that starts with `/`.

## Answer a question or free-text "Other"

When the runtime asks a multiple-choice question, the options appear in the conversation. Choose one of the offered answers or select **Other** to type a free-text reply.

## Edit or regenerate a message

For runtimes that support it (Hermes), you can edit a submitted user message or regenerate the last assistant response from the conversation controls. Editing truncates the conversation at that point and resubmits.

## Start a new Agent

Use the **New Agent** control to open a Session with the creator Agent when exactly one creator is configured in the runtime. This is available only when the provider marks one Agent as the creator. The creator interviews you with the `aos-agent-creator` skill, confirms the definition, and creates the Agent with the harness's own means. As soon as the Agent exists, it is stamped with the interview's Session, and Activity announces the new Agent once the harness lists it. You stay in the interview for as long as you like; its **New Agent** draft row leaves the rail, on every device, after the interview has been idle for 30 minutes, once you are not on it and it has no turn or question still open, and the interview's own link still opens it. An interview that made no stamped Agent stays a draft until you discard it or it is 48 hours old.

## Manage Agent visibility

Open **Manage Agents** to inspect the provider catalog. A visible, selectable Agent appears in the workspace roster. A hidden Agent remains provider-owned but is not selectable in normal navigation.

Each Agent shows a generated robot icon. The workspace saves the icon it shows to the runtime, so every browser draws the same one: Hermes stores it in the profile, OpenClaw in an Agent's own config entry, and OpenCode only reads an icon written by hand in the Agent file. Hiding an Agent frees its icon. A running Agent's icon blinks; an Agent waiting for you looks around and hops, and under reduced motion it holds still, looking aside.

Visibility edits are available only when the runtime exposes a native mutation and marks the entry editable. AOS confirms the provider result before updating the roster. Hermes can update native profile visibility; OpenClaw and OpenCode currently report their catalogs as read-only. Fixture changes are temporary.

The dedicated creator identity and provider/system definitions never appear in normal management. Agent creation is available only when exactly one native Agent is marked as the creator. The public fixture intentionally omits it. See the [runtime matrix](runtime-capabilities.md) for current support.

## Use Activity and notifications

Activity is the browser inbox for run completion, failures, questions, permissions, and Agent-creation outcomes. Provider state remains authoritative for the underlying work.

Each Session navigation row shows at most one status dot at a time. A state that needs your attention (waiting for input, error) outranks unread, which outranks an in-progress run with nothing pending:

- **Orange (waiting):** the Session is waiting for your input. Clears when you respond or the run finishes.
- **Red (failed):** the run failed.
- **Green (unread):** the Session has content you have not yet seen. Clears when you view the Session in a focused window. Browsing the Activity drawer does not mark anything read.
- **Blue (running):** a run is in progress and nothing else is pending. The dot breathes, and holds steady under reduced motion.

The selected visible and focused Session is already considered read, so its completion does not generate a separate alert. Events from other Sessions add unread markers and an in-app notice that names the Agent and its state.

### Notification preferences and the one-time ask

Notification preferences are on by default. The first time the browser receives a message from the operator, an inline card appears in the conversation offering to enable OS notifications. Tap **Turn on** to grant permission; tap **Not now** to opt out durably. You can revisit both choices in Activity settings at any time.

There is no modal or load-time permission prompt. The ask appears only once in a conversation, only after real operator traffic, and only if permission has not already been granted or denied.

### Categories and sound

Notifications are grouped into three categories: **input requests** (questions and permissions), **failures**, and **completions**. A short in-tab audio cue plays for input requests and failures — not completions — and only when the event is in a Session other than the one currently on screen. OS notifications use the OS default sound and follow OS Do Not Disturb; the in-tab cue is page audio and does not. Sound is never the only channel; all states remain visible in Activity.

### Burst coalescing

Events are coalesced per category: a 3-second window for input requests,
5 seconds for failures, 20 seconds for completions. Each window delivers one
notification per Session; a push older than one already sent for that Session is
skipped. Each notification is about one Session; tapping it opens that Session.

### OS notifications without an open tab (Web Push)

When the gateway is configured for Web Push, a device that has notifications turned on receives OS notifications even with no AOS tab open, via a service worker. When at least one tab is open and active on that device, the tab handles delivery and no OS alert is raised.

Cross-device suppression: push is not sent while you are present on any device — defined as a foreground AOS tab that has been active within the last three minutes, with a 60-second heartbeat. After you stop being present, a backgrounded or idle tab holds notifications for 60 seconds; a closed workspace holds them for about 2 seconds, long enough for a reload to reconnect. A Session on screen never alerts.

If the deployment does not configure Web Push, or if the origin is not HTTPS, notifications require at least one open AOS tab. Activity settings reflect the current state.

**Platform notes.** On iPhone and iPad, Web Push works only in installed web apps: tap **Share → Add to Home Screen** first. Safari on macOS shows the app icon and does not collapse multiple notifications. Firefox ESR is supported via the classic service worker API. On Chromium browsers an **Install AOS** button appears; other browsers show an installation hint.

### Privacy

Each notification carries the Agent name, Session title, the state, and — on
input requests — a credential-masked preview of the question or permission text
(at most 200 characters). Lock-screen visibility follows the OS Show Previews
setting; AOS adds no separate toggle. Multiple tabs elect one delivery tab so no
peer repeats an alert. Guest sessions receive no notifications and no activity
feed.

The bell opens an inbox of Sessions in two groups, "Waiting for you" then
"Unread". Each row shows the Agent tile, name, time, Session title, status dot,
and the question on waiting rows. Tapping a row opens that Session. Mark read
clears one unread Session; notification settings open from a header button in the
drawer. The bell badge color reflects the highest state among counted Sessions:
orange for waiting, red for failed, green for unread.

### Mute an Agent

To silence one Agent without hiding it, right-click its row in the rail (or
long-press it in the phone's Agent list) and choose **Mute notifications**, or
turn off its **Notifications** switch in **Manage Agents** (on the iPhone, touch
it in **Settings** › **Agents**). The mute is stored by
the runtime, so it applies on every device, and only where the runtime can store
it. A muted Agent sends no OS notifications and raises no in-app notice, sound,
or bell ring. Its Sessions stay in the Activity inbox under **Muted**, listed
last, and the bell does not count them. Its tile shows its count in gray with a
bell-off mark beside the name. Choose **Unmute notifications** to bring its
alerts back. Muting a hidden Agent is kept for when you show it again.

The inbox is built from the provider's unread and waiting state, so it lists
the same Sessions after a reload or a gateway restart; a Session leaves it once
it is read or answered. What a tab saw on top of that, such as a question's text
and an Agent the creator just made ("_name_ is ready", until opened or marked
read), lives in that tab's memory only. Browser and operating-system policies
may delay or suppress delivery; Activity remains the place to check.

## Change language and appearance

AOS supports English LTR and Hebrew RTL. Language, appearance, keyboard settings, inspector state, manually opened recent tabs, and the last workspace location (kept for 6 hours of use) are local browser preferences; they do not change native runtime state.

## Optional workflows

- [Configure voice](chat-voice.md)
- [Create a restricted guest invitation](invite-chat.md)
- [Troubleshoot AOS](troubleshooting.md)
