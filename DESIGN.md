---
name: AOS
description: A calm, provider-neutral workspace for operating AI agents.
colors:
  canvas: "var(--canvas)"
  background: "var(--background)"
  foreground: "var(--foreground)"
  card: "var(--card)"
  card-foreground: "var(--card-foreground)"
  primary: "var(--primary)"
  primary-foreground: "var(--primary-foreground)"
  primary-hover: "var(--primary-hover)"
  success: "var(--success)"
  destructive: "var(--destructive)"
  border: "var(--border)"
  ring: "var(--ring)"
  chart-1: "var(--chart-1)"
  chart-2: "var(--chart-2)"
  chart-3: "var(--chart-3)"
  chart-4: "var(--chart-4)"
  chart-5: "var(--chart-5)"
typography:
  body:
    fontFamily: "var(--app-font-sans)"
    fontSize: "1rem"
    fontWeight: 400
  label:
    fontFamily: "var(--app-font-sans)"
    fontSize: "0.875rem"
    fontWeight: 500
  heading:
    fontFamily: "var(--app-font-sans)"
    fontSize: "1.25rem"
    fontWeight: 600
rounded:
  base: "0.75rem"
  workspace: "var(--workspace-shell-radius)"
spacing:
  compact: "0.5rem"
  control: "0.625rem"
  panel: "1rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.base}"
    height: "2rem"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  tool-chrome:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    rounded: "{rounded.base}"
    padding: "{spacing.panel}"
---

# Design System: AOS

## Overview

**Creative North Star: "The Calm Operations Desk"**

AOS is a restrained operational workspace: the conversation leads, while
agent ownership, session state, and rich activity remain close at hand without
competing for attention. The visual language is deliberately quiet under
complexity—spacious, rounded, and legible rather than dashboard-like or
ornamental.

This document records reusable visual constraints. The workspace composition
and its prohibited departures remain authoritative in
[`docs/design/agent-workspace-design-lock.md`](docs/design/agent-workspace-design-lock.md);
product ownership and behavior remain in [`PRODUCT.md`](PRODUCT.md).

**Key Characteristics:**

- Conversation is the dominant surface; supporting panes are calm and
  progressively disclosed.
- A restrained violet signal and small teal accents carry emphasis, never
  broad decorative color fields.
- Theme, direction, motion preference, and safe textual inspection are
  first-class states rather than optional polish.

**The Calm-Under-Complexity Rule.** Use hierarchy, spacing, and semantic state
before adding visual treatment. A new treatment must make an operational
decision easier to scan.

## Colors

The palette is a cool, near-neutral canvas with a single violet primary and
semantic state roles that remain meaningful in both light and dark themes.

### Primary

- **Restrained violet:** `primary` carries committed actions, focus, active
  emphasis, and the primary workspace signal; `primary-hover` is its only
  interactive deepening. `primary-foreground` is the paired readable action
  text.

### Secondary

- **Quiet teal chart role:** `chart-2` is the cool counterpart to violet in
  data views. It is an information series, not a second action color.

### Tertiary

- **Chart-only warm and rose roles:** `chart-3` and `chart-4` distinguish data
  series. They do not replace semantic success or destructive feedback.

### Neutral

- **Layered cool surfaces:** `canvas`, `background`, and `card` establish the
  tonal hierarchy; `foreground` and `border` keep content and boundaries
  readable without heavy lines.
- **The installed title bar is `sidebar`:** an installed window paints the band
  behind the window controls from the theme colour, and that band meets the
  Agents rail and the inspector at both top corners, so it takes `--sidebar`.
  That band is browser chrome outside the page: no CSS rule reaches it, and
  neither a meta tag nor the JSON manifest can resolve a custom property.
  `shared/theme-color.ts` therefore reads the token at build time and converts
  it to sRGB for the `theme-color` tags and the manifest, keeping this file the
  only place the value is written. Renaming or reformatting the token fails the
  build rather than shipping a mismatched window.
- **Semantic state:** `success` represents completed or healthy work and the
  unread signal on navigation rows; `destructive` represents failure,
  cancellation, and confirmed destructive intent; `warning` represents work
  waiting on the operator. A navigation row shows one dot: waiting for input
  and failure outrank unread; unread outranks a run in progress.
- **Five-series data vocabulary:** `chart-1` through `chart-5` are the sole
  chart-series roles. Chart and rich-tool code uses these semantic roles rather
  than introducing local color literals.

**The One-Accent Rule.** Violet is reserved for actions, focus, and active
state. Do not use it as a decorative wash, a status substitute, or on every
container.

**The Pairing Rule.** Foreground and background are selected as semantic pairs,
not independently. Normal-sized action text and composer placeholder text must
retain at least 4.5:1 contrast in both themes.

## Typography

**Sans Font:** Inter (`--font-geist: Inter, ui-sans-serif, system-ui, sans-serif`)
through `--app-font-sans`. In Hebrew, `--font-hebrew: Arial, ui-sans-serif, system-ui, sans-serif`
is selected first (`html[lang="he"] { --app-font-sans: var(--font-hebrew) ... }`).
Neither Geist nor Noto Sans Hebrew is loaded; both names are legacy references
only.
**Mono Font:** `--font-geist-mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace`
is available for code-like material; it is not the default interface voice.
**Wordmark Font:** `--font-aos-wordmark: "Michroma"` — the only imported webfont
(`@fontsource/michroma/400.css`), for the wordmark on the full-page screens
(runtime unavailable and the native app's own screens). The desktop workspace
shows no wordmark.

**Character:** The interface uses one compact sans-serif system with moderate
weights, short headings, and durable body text. Labels support scanning; they
do not become a second decorative typographic layer.

### Hierarchy

- **Heading** (600, `heading`): concise panel hierarchy, and the product name
  the mobile header shows when no Agent is selected.
- **Body** (400, `body`): messages, descriptions, and tool content; rich-tool
  descriptions cap readable line length rather than stretching across the
  workspace.
- **Label** (500, `label`): controls, tabs, states, and compact metadata.

**The Operational Type Rule.** Use weight and spacing to establish hierarchy.
Do not use uppercase label noise, artificial display type, or undersized text
to make the workspace feel denser.

**Bold means new.** In every list of Sessions, and in the tab strip, a title is
regular weight, and only one that is unread or waits for the person is 600. A
list where every title is bold points at nothing. The selected tab has its line.
The desktop's Agent list goes one step up, since a name also heads its
description: 600, and 800 when the Agent has something new. A muted Agent stays
at 600. Activity holds only what is new, so there the weight names the Agent.
Phone titles keep the system font's own letter spacing.

**The macOS settings window** uses the Mac's own sizes instead of this scale,
in the system font: 13px (`0.8125rem`) text and 11px (`0.6875rem`) hints and tab
names. Its title, tabs, and page are one `canvas` surface with no title bar of
its own, and a group that only repeats its tab's name shows no heading.

Use the shared type scale before introducing one-off sizes. A containing title
must never appear subordinate to the items it introduces. Depart from the
shared scale only when a specific visual or accessibility constraint requires
it.

## Layout

At desktop capacity (≥ 64rem container width) the workspace is a rounded inset
shell with a spacious three-pane composition and conversation in the center.
The inset shell's border, radius, and ambient shadow only apply inside
`@container workspace (min-width: 64rem)`, and come from the frame tokens
`--workspace-shell-gutter` (1rem), `--workspace-shell-border-width` (1px),
`--workspace-shell-radius` (1.375rem), and `--workspace-shell-shadow` in
`src/app/globals.css`. An installed window drops all four: see
`display-mode` below.
Sessions switch in the inspector's Open sessions list while the inspector is
open, and as real tabs with an active underline while it is collapsed. The
strip and the inspector trade places in one 240 ms motion that reduced motion
removes, and one toggle rides the conversation's top-end edge. Supporting
panels hold agent identity, status, description, and sessions rather than
dashboard cards or extra navigation. The desktop workspace carries no brand:
the browser tab, the installed window, or the app's window already names the
product, so the Agents panel opens on its heading, with its actions on that
line. In the macOS app the panel's top row stays clear for the window buttons
and takes the panel's actions, except in full screen.

At narrow capacity (below 64rem) the workspace is edge-to-edge, viewport-
filling, with compact system-style chrome. Mobile navigation has its own first
screen (every Agent's face, then the latest Sessions of all of them) and a page
per Agent, at the logical-start edge; the tab strip is hidden. Pointer and hover media queries govern the _reveal behavior_ of
hover-only controls (for example `.tabClose`), and are the documented exception
to the container-query rule because they are not expressible as container
queries.

Logical properties (`inline`, `block`, `start`, and `end`) are required for
layout direction. English LTR and Hebrew RTL share the same hierarchy, keyboard
flow, focus behavior, and comfortable density; message content retains its own
automatic direction where needed.

The shell is an inline-size container (`container: workspace / inline-size`).
At 64rem, 80rem, and 90rem of available container width it progressively opens
the established three-pane composition. At coarse pointers, buttons, button
roles, and tabs have at least 2.75rem inline and block target dimensions.

An installed window (`display-mode: standalone`, `minimal-ui`, or
`window-controls-overlay`) supplies its own title bar, corners, and shadow, so
the frame tokens collapse to zero there and the workspace fills the window edge
to edge at every capacity. The list is positive rather than a negation of
`browser` so an unknown feature keeps the frame, and `fullscreen` is excluded
because an ordinary tab at F11 reports it too. The three-pane composition,
pane dividers, and every container tier are unchanged; only the frame goes.

**The Capacity-Not-Viewport Rule.** Workspace layout responds to usable inline
space, including enlarged text. Do not add viewport-only pane breakpoints that
can hide controls or create page-level horizontal overflow at 200% text scale.
Pointer and hover media queries that govern reveal-only behavior are the stated
exception, as is the `display-mode` query above: an installed window is an
environment, not a capacity, and has no container equivalent.

## Elevation & Depth

Depth is tonal first: the cool canvas, application background, cards, muted
surfaces, and quiet borders create the reading order. The shell alone receives
a broad low-elevation shadow to separate the inset application from the page;
drawers use a scrim and their own restrained shadow. An installed window has no
page to separate from, so that shadow is absent there. Rich tools are bordered
cards, not floating glows.

**The Tonal-First Rule.** Prefer a surface step or a border for structure. Use
shadow only for the application shell, a transient drawer, or a state where
spatial separation is necessary; never add colored zero-offset glows.

## Shapes

The system is gently rounded rather than bubbly. The shared base radius shapes
controls, fields, tabs, and rich-tool cards; the shell uses its distinct larger
inset radius. Borders are quiet and functional, while a visible violet ring
with offset is the universal keyboard focus treatment.

**The Focus-Is-Geometry Rule.** Focus remains visible in light and dark themes
and must not be replaced by color-only hover feedback, a shadow, or an
animation.

## Density

Controls follow a four-band height scale: 28 px (compact inline), 32 px
(default control), 36 px (comfortable action), 40 px (prominent button or
avatar). The radius scale (`--radius-sm`, `--radius-md`, `--radius-lg` and
wider steps) is defined relative to the single `--radius` base in
`src/app/globals.css`. Theme and locale toggle buttons are 1.75 rem square at
fine-pointer sizes; the global coarse-pointer rule lifts every button target to
2.75 rem. The inspector and session-tab header share the same block height band
so their borders meet as a single line.

## Components

**The Native-Primitives Rule.** Start with Assistant UI's established concepts,
primitives, and component compositions. Adapt them through their intended
composition and styling seams before introducing a parallel abstraction or
replacement. A custom implementation must answer a product requirement the
standard component cannot express and record that reason.

### Buttons

**Character:** compact, native-feeling controls with a clear action hierarchy.

- **Primary:** uses the semantic violet primary pair; hover uses the dedicated
  hover role, and destructive actions use the destructive role rather than
  violet.
- **Secondary, outline, and ghost:** preserve dense workspace scanning with
  tonal hover states instead of additional accent colors.
- **Focus and motion:** a visible ring marks keyboard focus; reduced motion
  removes state transitions and active translation without removing feedback.

### Inputs / Fields

**Character:** quiet, bordered editors that make text the object of attention.

- **Style:** textarea and related fields use the neutral surface, border, and
  readable muted placeholder role.
- **Validation:** invalid state uses semantic destructive color and the same
  focus geometry as other interactive controls.

### Cards / Containers

**Character:** tonal, bordered, and purposefully sparse.

- **Workspace shell:** the rounded inset container establishes the application
  boundary and owns the only ambient workspace elevation.
- **Tool chrome:** rich tools are compact cards with a local heading, semantic
  lifecycle label, optional actions, and no decorative status glow.

### Navigation

**Character:** stable, pane-oriented, and progressively disclosed.

- **Sessions:** switch in the inspector's Open sessions list while it is
  open, and render as tabs with a clear active underline while it is
  collapsed, never pills or badges. A tab takes its title's width; tabs shrink
  together only when the row is full.
- **Agents:** retain a persistent distinctive icon plus a separate status
  indicator; status must not be conveyed by icon color alone. The icon is a
  generated robot tile from `src/components/agent-icons`: one of 34 flat
  silhouettes in one of 8 muted tones, with a two-bar pair sensor. Every
  visible Agent's pair is unique until more than 272 are visible: a new icon
  takes the least-used silhouette, then its least-used tone. The tile is decorative (`aria-hidden`); the Agent name carries the
  accessible label. A hidden Agent in Manage Agents shows one neutral outline
  tile with no sensor.
- **Draft Agent rows:** every draft shares one dashed tile. It is named by its
  creator Session's title, or `New Agent` while that title is empty or generic,
  and its second line reads "Draft · <start time>", or "Draft" when the runtime
  reports no start. Its accessible name is "<title>, draft", and it shows the
  status dot of its single creator-owned Session.
- **Narrow capacity:** below 64rem the tab strip is hidden and the navigator
  provides Session navigation. Its first screen shows every Agent's face, then
  the latest Sessions of all Agents, whoever waits for the person first; a face
  opens that Agent's own page. The header's start button opens it, and so does
  a swipe toward the logical end from anywhere on it, which it follows.
  Choosing a Session dismisses it immediately; merely browsing does not mark
  anything read. Preserve focus restoration on close.
- **Phone (below 40rem):** one page shows at a time. The conversation lies over
  the navigator and slides off it, so the start button reads as Back and leads
  to the page the conversation was opened from: its Agent's page, or the first
  screen, and its name says which. Pages carry a title in the bar, round floating
  controls, faces cut round, rows edge to edge with inset hairlines, and search
  in reach of the thumb. Session rows look the same on both lists: a dot in the
  gutter, the title with its pin and platform, the time and a chevron, then the
  Agent and the state in words. The first screen's search also asks the
  provider, so it finds Sessions no list has loaded. A list has no line under
  its last row, and a heading stands nearer its own rows than the ones before.
  Settings' Agents page lists every Agent the same way: touching one opens a
  menu of what can change, and a handle at the row's end reorders it. The menus
  read at the size of the lists they open over. Rows are compact: a 40-pixel
  face, a 16-pixel title over a 14-pixel detail, about 60 pixels in all, and 44
  for a title alone. The first screen shows no title; every other page's stands
  in its bar, centered between the round buttons.
  The conversation's bar is one 44-point row: Back, one capsule with the
  Agent's face, its name and the Session's title, and Activity. The
  conversation scrolls beneath it and fades out, and the Agent's identity above
  a reply is left to screen readers, since the bar already names it. As the
  conversation moves it has the screen's own rounded corners and casts a shadow,
  and the page beneath moves less and lies in its shade.
  While pages move, by finger or by tap, a bar's round controls stay where they
  are (`data-hold`) and turn into the next page's: one glyph blurs into the
  other, the capsule shrinks away, and that page's own controls take over once
  it is in place.
  What floats over a page is glass (`--glass`, `--glass-edge`, `--glass-blur`,
  `--glass-material`): a body a shade darker than the page, a white rim, a dark
  hairline, next to no shadow; opaque under reduced transparency. Mark a glass
  button with `--glass-control: 1` and it answers a finger (Motion › Touch). An iPhone build with the
  shell's `system-glass` feature has the system draw it instead. Use it for
  controls of one line, clear of the safe areas, since the system squeezes its
  glass out of them; the composer keeps the drawn glass (`--drawn-glass`).
  The context gauge appears from 75% full, with its percentage; before that only
  a keyboard or a screen reader reaches it.
  What the person said sits in the accent color. From 40rem to 64rem the
  navigator stays a drawer over a scrim that a swipe toward its edge closes.

#### Session status dots

A navigation row shows at most one dot. Priority, highest first:

| State   | Color                      | Meaning                                                                                                                                                            |
| ------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Waiting | `--warning` (orange)       | Session is waiting for user input. Also covers attention.                                                                                                          |
| Failed  | `--destructive`            | The last run failed.                                                                                                                                               |
| Unread  | `--success` (green)        | Session has content the user has not seen. Clears on focused view. A Session marked unread stays unread until you open it afresh, send a message, or mark it read. |
| Running | `--info` (blue), breathing | Active model turn in progress.                                                                                                                                     |

The row's accessible name still lists every state; only the visual dot collapses.

**Agent tile badges.** On Agent rows (desktop rail and phone list), a count
badge sits on the tile's top inline-end corner. It shows that Agent's counted
Sessions, capped at 9+, in the same priority color as the bell (orange, red, or
green). A running Agent with nothing counted shows a small breathing blue dot.
The badge replaces the row-end dot on Agent rows; Session rows keep their single
dot. The bell and tile badges share the same priority color rule. Row count pills
(violet) were removed; counts now live on the tile corner, not on the row end.
The row's accessible name lists the states, e.g. "Travel Planner, Trip planning,
2 unread, 1 waiting for you". The badge number is centered by layout with
tabular figures. Browsing the Activity drawer marks nothing read.

**Muted Agent.** A muted Agent's badge keeps its own count in neutral gray
(`--muted-foreground`), never a status color, and its running dot stays. A
bell-off glyph sits beside the name, the tile does not hop (the hop is a motion
alert), and the row's accessible name adds "Notifications muted". The row menu
offers Mute or Unmute notifications only where the runtime can store the mute.

### Rich Output

**Character:** informative when available and inspectable when it is not.

- **Todos and activity:** stay eager because the default workspace uses them;
  Todos progress has a localized accessible name and a proper heading level.
- **Optional visuals:** question and permission renderers load on demand
  behind a localized loading state and error boundary.
- **Fallback:** loading or failure leaves an inspectable textual/JSON
  representation available. Markdown follows the same rule: plain text stays
  lightweight, while deferred Markdown retains a localized raw-text fallback.
- **Safety:** charts, maps, Mermaid, tool results, and generated content retain
  textual alternatives. Never execute generated browser code or arbitrary HTML,
  save inside the sandboxed MCP App frame described under **MCP Apps**.
- **Mermaid size follows the diagram:** one that fits stays a compact card at
  its natural size with no controls. One past 36rem wide or 24rem tall widens to
  the message content width and renders in a bounded, scrollable frame (max
  `28rem` tall) that scales the diagram down only to a readable floor, with zoom
  and an expanded view in the card's existing footer row. The diagram renders in
  one place at a time, and the source fallback stays available in every state.
- **Published artifacts:** audio, video, and images are first-class inline
  outcomes with no download control of their own. Audio and video play in the
  message as native players inside a `w-full max-w-[30rem]` container, whose
  own controls carry the download, and never open the side panel. An image
  shows in the message as a bounded preview (max height `max-h-64`), never at
  its original size; activating it opens the file's view in the side panel,
  whose own toolbar carries the download. Video is likewise bounded
  (`max-h-96`). Every other artifact is a compact card showing the file name,
  type, and size: its name opens the side panel and a Download control sits
  beside it. The side panel's header names the file and its type with a Close
  button; Esc or Close returns focus to the control that opened it, and leaving
  the Session closes it. The inspector's collapsible Artifacts list names every
  file the Session published, newest first — attachments and the files App
  views show — each opening in the side panel with its own Download; a Session
  that has published none shows no list. A file published again, as the same
  Artifact or as the file its tool identifies across calls, is listed once, at
  its latest publication, and every open App view of it re-reads it when a
  later call shows it again. A failure
  states what happened in place, and a provider that no longer holds the bytes
  says so and drops the download it cannot honor.
- **MCP Apps:** the one exception to "never run arbitrary HTML". A tool whose
  own MCP server declares a `ui://` view renders that server-authored HTML as
  an inline card in the message, inside a double iframe on the deployment's
  one sandbox origin (each view's own CSP, built from its declared domains);
  nothing else ever runs there, save the artifact
  view's Agent HTML, which runs its inline scripts one frame deeper with an
  opaque origin of its own and no network, frame, or form directly — with
  in-memory storage for the preview and https links relayed through the
  workspace. The card follows the App's
  requested height up to 80% of the viewport. The App may ask for fullscreen,
  which covers the viewport in place under the side panel's header (the
  view's name, the shown file's type, and a localized close control that takes
  focus and returns it to where the view came from), or for the side panel
  (`pip`), which shows the
  view in the inspector's place on wide screens and in the focus-managed drawer
  on phones, one view at a time. The frame reloads whenever the view moves. Its
  message keeps a localized "Shown in the side panel" note with a control that
  returns it; the panel's close control, which takes focus when the view
  arrives, Esc from the panel, and leaving the Session return it too, and focus
  follows it back to the card. Loading, failure, and an unavailable view read as
  card states. The card has no header: the view sits in the message, followed by
  the compact "Used <tool>" row that keeps the call's textual details in every
  state. A view downloads and opens only its own call's files. Charts, maps, and
  stats are the `aos-ui` server's own App views (`render_chart`, `render_map`,
  `render_stats`), and `present_artifact`'s view shows the file it presents.

### Notification ask and settings

**Character:** calm, inline, and non-intrusive.

- **Ask surface:** the permission ask appears as an inline card in the notice
  slot of the conversation — never as a modal, a load-time interstitial, or an
  automatic browser prompt. It appears once, after the first real operator
  message, and only if permission has not already been granted or denied.
- **Actions:** the card offers a primary **Turn on** button (violet primary
  pair) and a ghost **Not now** button. Declining opts out durably; the card
  does not reappear.
- **Copy:** calm and operational — state what turns on without urgency. No
  promotional framing.
- **Settings:** every closed-app delivery state (push enabled, push not
  configured, HTTPS required, permission denied, not asked yet) is legible in
  the notification settings panel. Controls use native checkboxes; no custom
  toggle replaces them.
- **Motion:** the card fades in over 200 ms on entry; `prefers-reduced-motion`
  suppresses the transition while the card remains visible.
- **Sound:** the in-tab audio cue is a brand asset — the elementary OS sound
  theme, released under the Unlicense, at `public/sounds/urgent.wav`. Sound is
  never the only notification channel; all states are legible without it.

### Activity drawer

**Character:** an inbox of Sessions, not a flat event history.

- **Groups:** "Waiting for you" (Sessions expecting input), then "Unread".
- **Waiting rows:** each stands alone on a warning tint with its question, the
  one thing in the pane that asks for attention.
- **Unread rows:** an Agent's Sessions sit together under one tile, name, and
  time; past the third they fold behind "+N more". A failed one says "Failed"
  before its title. The group says they are unread, so rows carry no
  dot. A row opens its Session.
- **Mark read:** clears one unread Session from the pane. A mouse reveals it on
  the row; a finger swipes the row toward its start, or presses and holds it. Waiting rows have no
  mark-read control; only answering the question clears waiting. Mark all read
  is enabled only when some counted Session is unread and not waiting.
- **Empty state:** "Nothing needs you right now."
- **Notification settings:** a header button opens a settings view inside the
  same drawer; Back returns to the inbox. In the iOS app it opens the app's own
  Settings instead.
- **Phone:** Activity is a full page with the first screen's rows, so a waiting
  one has the gutter's dot in place of the tint. Opened from the first screen it
  is a page of the navigator, and Back returns there.
- **Scope:** the bell, the inbox, and the Agent tile badges count only Sessions
  whose Agent has a rail row (visible or draft). Read Sessions leave the pane.
  Browsing marks nothing read.
- **Muted group:** a muted Agent's Sessions are listed last under "Muted", with
  rows like the others, folded until opened. The bell does not count them; Mark all
  read covers their unread rows, and only answering clears a waiting one.

**Bell badge color.** The badge uses the status color of the highest state among
counted Sessions: orange (warning) when any is waiting, else red (destructive)
for a failure, else green (success) for unread. Running never colors it. The
accessible name lists the states, e.g. "Activity, 4 unread, 1 waiting for you,
1 failed".

### Conversation and Execution

The conversation is the product surface; execution history supports it. Keep
internal work compact and inspectable without allowing it to compete with the
assistant's answer.

- **Separate trace from outcome:** reasoning, commands, and progress belong to
  a cohesive execution trace. Final prose and meaningful interactive or visual
  output remain first-class message content and are never hidden by execution
  chrome.
- **Fold a settled turn's work:** provider order is absolute, so a part never
  moves relative to another, and consecutive ordinary tool calls read as one
  run. Once the turn settles, everything before its final answer — mid-turn
  prose, tool runs, reasoning — collapses into one "Worked for 29 s" disclosure
  that keeps its contents in that order inside it. Work the turn did after its
  final answer folds too, into its own disclosure after that answer, named by
  what it ran. Rich tool views, question and
  permission flows, subagent activity, and attached data, media or sources stay
  outside the fold. A question keeps the prose it directly follows outside the
  fold too: the turn goes on after the answer, but that prose is what the
  question asked about. Nothing folds while the turn is still running: a live
  turn offers only the elapsed time.
- **Tool facts live in the trace:** a tool row reads by the provider's ACP
  kind when it declares one and by the tool's name otherwise, and carries its
  paths and duration. Diffs sit folded inside the edit tool's details, with
  "+N −M" on the row and the turn's total in the fold summary ("Changed 3
  files +42 −7"). A live terminal opens while its command runs and folds with
  the turn once it settles. Paths, patches, and terminal output render
  left-to-right in both locales. Each keeps a plain-text fallback.
- **Compaction is a quiet divider:** it sits outside the fold, keeps its summary
  behind a disclosure, and splits the fold into before and after when it lands
  mid-turn. A failed compaction is a warning System Notice.
- **Runtime status is a quiet, live-only line:** a `notice` session update from
  the runtime reads as a single muted line in the turn, with a kind icon chosen
  by `_meta.hgw.kind` (heartbeat, loop, goal, process; any other kind gets a plain status icon). A `warning` or
  `error` severity becomes a System Notice instead. Notices are never stored in
  history: they arrive as live stream events and travel with the turn they land
  in, or append to the latest assistant turn when no run is active.
- **Stops say why:** a turn stopped at the length limit or refused by the
  provider gets a warning System Notice under the message, and the fold
  headline says so ("Stopped at the length limit after 40 s"). A turn the
  operator stopped before any reply keeps the fold's
  headline as a line of its own ("You stopped"), never an empty reply. A
  failure notice names the provider and model when the runtime reports them.
- **Usage stays in the composer:** the last turn's tokens and the Session cost
  appear only in the composer's context popover; messages carry no numbers.
- **Subagents stay visible:** each subagent is one row after the call that
  spawned it, outside the fold: its status, its goal on one line, a live
  timer, and a second line with the child's newest sentence or the kind and
  name of its newest tool call, then its summary or its failure. A child that
  waits on a request says "Needs your answer", and the request is answered
  under its row, on the child that asked. Consecutive subagents form one group
  whose header counts each child's own status; the group collapses to its
  header once every child is done, unless the reader chose otherwise. The
  spawning call itself reads as an ordinary row ("Delegated 4 tasks"). A row's
  panel mark opens the child's transcript in the side panel, live and to read
  only, never as a Session of its own; it renders like the thread, with Stop
  only where the child can be stopped alone. While a subagent runs or waits, a
  one-line strip above the composer lists it.
- **Preserve fidelity:** retain provider order and lifecycle, render each piece
  of content once, and degrade to an honest inspectable fallback when richer
  presentation is unavailable.
- **Use a quiet operational grammar:** disclosures, icons, labels, and status
  signals remain consistent across tools. Summary rows communicate what
  happened; details remain available without turning the trace into a stack of
  cards.
- **Out-of-band questions:** when the runtime exposes `interactions`
  (`src/components/runtime-interactions/question-composer.tsx`), questions
  surface as a single answer form beside the composer rather than as an
  answerable card in the transcript. The transcript keeps a read-only record
  (`src/components/tool-ui/question-flow.tsx`). An "Other (type your answer)"
  free-text row is always offered when options exist and freeform is allowed;
  the send button is disabled until at least one option or a non-empty free-text
  answer is present.
- **Side questions:** `/btw <question>` asks in a fork of the Session (ACP
  `session/fork`) that the tray archives at once, so no list shows it, and
  answers in a tray above the composer, one answer per question, while the
  turn keeps running. Copy keeps the text; Continue in a fork opens the fork
  as an ordinary Session, which is how to reply; Dismiss deletes the fork. The
  tray belongs to the tab: a reload removes it and leaves the fork archived.
  The asking tab raises no alert and lists no Activity row for its forks.
- **Inline permissions:** a permission request is answered on the card of the
  tool call it guards (`src/components/tool-ui/permission.tsx`), or on a
  standalone permission card in the current turn when the runtime cannot name
  that call. The card shows what is approved: a plan as Markdown, an edit as
  its diff, any other call as its arguments. A choice the runtime named keeps
  that name. The composer stays in place; new messages wait in the runtime and Edit and Retry
  wait until the request is answered. "Allow always" asks for confirmation
  first. Once the guarded call settles, its own view replaces the card; a
  standalone card leaves as soon as it is answered.
- **Edit in the composer:** Edit on a user message opens it in the composer's
  place, under an "Editing message" line that names it; the message itself
  stays as it is in the thread. The draft already written waits, hidden, and
  returns when the edit is sent or cancelled. An edit carries only its text:
  attach and voice show disabled, and a blank edit is never sent. One edit is
  open at a time. Stopping a turn from this tab before any reply opens its
  message the same way, as Claude Code hands such a prompt back: the corrected
  message replaces the stopped one instead of following it, and cancelling
  keeps the message as sent.
- **System notices:** anything AOS or a provider says about a failure or an
  unavailable output renders in the System Notice panel with the AOS source
  label, never as message prose. The operator cannot then mistake it for the
  Agent's words.
- **Protect reading orientation:** search, expansion, live updates, and
  responsive reflow preserve the user's place. The same information hierarchy
  and interaction model holds across keyboard and pointer use, narrow and wide
  layouts, LTR and RTL, and reduced-motion preferences.
- **The thread is virtualized:** a Session longer than 30 messages mounts only
  the messages near the viewport, with spacing standing in for the rest
  (`src/components/assistant-ui/elements/thread-message-list.tsx`). A shorter
  one mounts whole. The list follows Assistant UI's virtualization guide:
  `unstable_useThreadMessageIds` with `ThreadPrimitive.Unstable_MessageById`,
  windowed by `@tanstack/react-virtual`. Both Assistant UI APIs are marked
  unstable and experimental, so re-check them on every Assistant UI upgrade.
  The virtualizer never moves the scroll position for a resize: the browser's
  scroll anchoring does (`overflow-anchor`; Safari 27 and later, so earlier
  Safari is not supported), and its `shouldAdjustScrollPositionOnItemSizeChange`
  guard is an instance field set to decline. The reading-position controller keeps follow mode, bookmarks, and
  re-anchoring. Conversation search matches the message data and brings an
  unmounted match into the window before highlighting it. The message that last
  held focus stays mounted. Only the newest message plays the entrance
  animation. The browser's own find and a screen reader's browse mode reach
  only the mounted messages of a long Session. Folds and disclosures the
  reader opened or closed stay that way while the thread is open, across a
  message's remount; a Mermaid diagram's zoom and pan reset.

  Where the runtime advertises `historyPages`, a Session opens at its newest
  page and older history loads as the reader scrolls up
  (`thread-history-load-earlier.tsx`). The top row reads the page before once
  it comes within one viewport height of the top, and offers the same read as
  a "Load earlier messages" button; a failed read waits for that button. The
  row is observed afresh after every page, so a page that lands never counts
  as still in view. Past the last page the row reads "Beginning of
  conversation", or "Earlier messages can't be loaded" where the gateway's bound
  stops the reading. While a page lands, the message the reader is looking at
  (their bookmark, else the first message in view) stays mounted, and a
  correction measured from the DOM puts it back where the reader saw it before
  paint. The correction repeats on the next commits until one moves nothing,
  because the browser declines to anchor a message whose own spacing changed,
  as it does when the window moves to the corrected place and mounts messages
  never measured above it. A reader following the latest message is left
  following.

### Motion

**Character:** short state confirmation, never spectacle.

- **Normal preference:** status changes, drawers, dialogs, accordions, and Todos
  progress may transition to clarify a state change.
- **Reduced preference:** alert dialogs, accordions, Todos progress, workspace
  controls, drawers, and rich presentation fallbacks intentionally remove
  animation or transitions while preserving visible state and focus behavior.
  A drawer still follows the finger during a swipe, which is direct
  manipulation rather than animation.

- **Agent tile:** the pair sensor follows a fine pointer and blinks while the
  Agent runs. While the Agent waits on the person, the pair looks away and
  back, the tile hops, and the pair turns toward the conversation as it lands
  and holds there: the inline end, or the inline start from the inspector. Under reduced motion the pointer tracking, blink, and hop stop,
  the waiting pair keeps its aside pose, and the status indicator still states
  either state. While the composer has focus, the tile and the running status
  dot rest the same way (pointer tracking continues), so typing stays fast.
- **Bell ring:** when a Session newly starts waiting, the bell swings once
  (about 0.7 s) at the in-tab chime moment, even with sound off. It does not
  ring for the Session on screen, for re-sent gateway events, twice within 3 s,
  or under reduced motion.

- **Menus:** a menu grows out of the control or finger that opened it and leaves
  faster than it came. On the phone it is glass (`--menu-glass`, always drawn by
  the page) and springs open: a button's menu takes the button's place, and a
  long press blurs and darkens the page around the held row, face, or message,
  which stays sharp with its menu beside it. Reduced motion keeps only the fade.
- **Touch (phone):** glass swells, lights up where it is touched, and leans
  after the finger; a held row sinks until its menu opens. A quick tap still
  shows it (`touch-press.ts`). Reduced motion keeps only the light.
- **A finished run (phone):** when the run on screen ends, the Agent's face nods
  once with its eyes squeezed shut. A failed run, a question, or another Session
  taking its place never nods.
- **Agents at rest (phone):** where Activity has nothing for the person, up to
  three Agents look about once and close their eyes. One at work stays awake.
- **Taps (iPhone app):** the phone taps once, lightly, for whatever a finger
  taps, a row or a menu's item too, and for a swipe that passes the point where
  letting go acts; more firmly when a held row's menu lifts, the run on screen
  finishes, or a Mac's question is allowed. One touch is never felt twice, and a
  tap is never the only sign.

**The Motion-Is-Optional Rule.** Motion may confirm a change, but the changed
state must be legible without it. Do not make progress, errors, or focus depend
on animation.

## Do's and Don'ts

### Do:

- **Do** use the semantic primary, success, destructive, and chart roles from
  the shared token layer in both themes.
- **Do** preserve the conversation as the dominant surface and use progressive
  disclosure for supporting workspace detail.
- **Do** use logical CSS properties and verify English LTR and Hebrew RTL after
  a layout or control change.
- **Do** use container capacity for workspace reflow, preserve drawer focus
  behavior, and keep coarse-pointer targets at the documented minimum.
- **Do** provide localized accessible names, meaningful heading order, visible
  focus, reduced-motion behavior, and inspectable rich-output fallbacks.
- **Do** reference the design lock before changing shell composition, sessions,
  agent identity, inspector scope, or ornamental treatment.

### Don't:

- **Don't** introduce hard-coded chart or rich-tool status colors, colored
  glows, contrast-unsafe placeholder styling, or a second primary accent.
- **Don't** replace sessions with pills or badges, turn the workspace into a
  dashboard, add department navigation or window traffic lights, or use
  ornamental effects.
- **Don't** create a viewport-only layout branch that causes overflow or makes
  controls unreachable at enlarged text sizes.
- **Don't** use motion as the only status signal, suppress keyboard focus, or
  lower contrast for decorative subtlety.
- **Don't** make rich output opaque or executable: preserve textual inspection
  and never run arbitrary HTML or generated code in the browser outside the
  sandboxed MCP App frame.
