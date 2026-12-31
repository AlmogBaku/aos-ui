# AOS-ui Agent Workspace Design Lock

This is the durable visual source of truth for the workspace approved on
2026-09-04. Impeccable's generated working files and screenshots remain local
and gitignored; this short record is part of the product documentation.

Implementation invariants:

- Preserve the rounded inset application shell and spacious three-pane composition
  on desktop. Mobile is an edge-to-edge, viewport-filling workspace with compact
  system-style chrome.
- Keep the conversation as the dominant surface.
- On desktop, Sessions switch in the inspector's Open sessions list while the
  inspector is open, and as real tabs with an active underline while it is
  collapsed. The strip and the inspector trade places in one short motion, and
  one toggle rides the conversation's top-end edge: in the strip's end slot
  while tabs show, beside the inspector while they hide. On mobile, hide the
  tab strip and expose multi-Session navigation through the Agent and Session
  drawer.
- Use the temporary AOS placeholder mark at small scale and the violet/teal palette sparingly.
  The desktop workspace shows no brand: its Agents panel opens on its heading.
  Phone layouts are unchanged.
- Give every primary Agent a persistent, distinctive icon and a separate status indicator.
- Keep the inspector limited to Agent identity, status, description, and
  Sessions. An MCP App view in the side panel may temporarily take its place;
  while it does, the tabs return and the view's own close control stands in
  for the toggle; returning the view to its message restores the Agent
  inspector. Narrow layouts use the established focus-managed drawer.
- A selected `New Agent` draft shows neither the Session tab strip nor the
  inspector; a `Discard draft` control takes the tab strip's place.
- Do not add department navigation, window traffic lights, dashboard cards, or ornamental effects.
- Prefer native-feeling shadcn controls, comfortable spacing, clear contrast, and progressive disclosure.

Mobile navigation starts at one screen: every Agent's face, then the latest
Sessions of all Agents. A face opens that Agent's page; a row opens its Session.
On a phone each is a full page and the conversation slides over them; Back, or a
swipe toward the logical end that the page follows, returns to the page
the conversation was opened from. Round controls and the conversation's one-row
bar are glass that content passes beneath. The active Agent changes only when a Session
is chosen. Activity is reachable from the first screen and the conversation,
while merely browsing does not mark a conversation read.

Any intentional visual departure must be called out before it is introduced.

## Intentional departures introduced 2026-09

- **A large Mermaid diagram spans the message content width:** diagrams wider
  than the shared `max-w-2xl` card were scaled down to illegibility. One that
  fits keeps the compact card and no controls; a larger one widens to the
  message content width and gains zoom and an expanded view in its existing
  footer row, rather than an overlay or a second card.
- **Attention color is orange (`--warning`):** waiting-for-input and attention
  states use the semantic `--warning` token. Blue (`--info`) was tried on
  2026-09 and replaced on 2026-09-20 because it read as informational rather
  than as a request for the operator.
- **Unread dot uses `--success` (green):** a green dot marks Sessions with
  content the user has not yet seen.
- **Running indicator uses a breathing blue dot (`--info`):** an active model
  turn breathes in blue, not violet. Teal was replaced on 2026-09-20.
- **One dot per row, by priority (2026-09-20):** waiting for input, attention,
  and failed outrank unread; unread outranks a running turn. The earlier
  two-dot rendering was withdrawn because two dots on one row read as a bug.
  The row's accessible name still states every state.
- **Row Activity count pills removed:** navigation rows no longer carry violet
  count pills. Unread counts have returned as tile corner badges (see below), not
  row-end pills; the bell and tile badges share the priority color rule and both
  count Sessions whose Agent has a rail row.
- **Activity as a per-Session inbox:** the bell opens an inbox of Sessions in
  two groups ("Waiting for you", then "Unread"), not a flat event history. Each
  row shows the Agent tile, name, relative time, Session title, status dot, and —
  on waiting rows — the question text. Read Sessions leave the pane; the Session
  list is the history.
- **Bell badge in status colors with ring:** the bell badge uses orange (warning)
  when any counted Session is waiting, else red (destructive) for a failure, else
  green (success) for unread. Running never colors it. When a Session newly
  starts waiting, the bell swings once (about 0.7 s) at the in-tab chime moment;
  it does not ring under reduced motion.
- **Per-Agent count badge on the tile corner:** each Agent row's tile carries a
  count badge at its top inline-end corner — that Agent's counted Sessions, capped
  at 9+, in the same priority color as the bell. A running Agent with nothing
  counted shows a small breathing blue dot. Session rows keep their existing
  single dot.
- **Drawer browsing marks nothing read:** the Activity drawer is browse-only;
  reading a Session there does not change its read state.
- **A muted Agent stays visible but quiet:** muting an Agent stops its alerts
  (OS notifications, in-app notice, chime, ring) without hiding its work. Its
  Sessions keep their inbox rows in a "Muted" group listed last, and its tile
  keeps its count in neutral gray with a bell-off mark, so the state reads
  without a status color claiming urgency. The tile does not hop while muted,
  since the hop is itself an alert. The bell counts only Agents that are not
  muted, so their tiles still add up exactly to it.
- **Published Artifacts render inline:** audio and video play as native players
  in the message; an image renders as a bounded preview (max height `max-h-64`)
  that opens its view in the side panel. Every other Artifact is a compact card
  showing the name, type, and size; its name opens the side panel and a
  Download control sits beside it. The inspector's collapsible Artifacts list
  names every published file, newest first, and is absent until there is one.
- **Density pass (2026-09-20):** control heights follow a 28/32/36/40 px band
  scale; theme and locale buttons are 1.75 rem square at fine-pointer sizes.
  The `--radius-sm|md|lg` token scale is live in `src/app/globals.css`.
- **Question surface in the composer (2026-09-20, b6787b6):** when the runtime
  exposes `interactions`, the question form surfaces beside the composer and
  the transcript keeps a read-only record. An "Other" free-text row is always
  offered when freeform is allowed.
- **Phone navigation (2026-12-31):** the two-level drawer became the first
  screen, Agent pages, and a conversation that slides over them, as described
  above. The phone's user messages take the accent color.
- **Mobile drawer changes (2026-09-20), superseded on phones:** the two-level drawer opens when the
  operator taps the search / new-session control in the compact mobile header;
  the new-session control in the drawer is compact rather than a full-width
  button.
- **No inset frame in an installed window (2026-09-22):** the rounded inset
  shell stays the desktop composition in a browser tab, but an installed PWA
  window drops the outer gutter, the border, the radius, and the ambient
  shadow, because the operating system window already draws a title bar,
  corners, and a shadow. Two frames read as one ring of dead space and the
  `--canvas` colour behind it says nothing. Four frame tokens in
  `src/app/globals.css` carry it, gated on `display-mode: standalone`,
  `minimal-ui`, and `window-controls-overlay`. The panes, dividers, tab strip,
  and inspector are untouched.
- **Generated robot Agent icons (2026-09-25):** the Lucide Agent symbols, the
  unused image variant, and the `unassigned` draft glyph are replaced by one
  generated tile: 34 flat robot silhouettes in 8 muted tones, unique per
  visible Agent and stored opaquely in the runtime's own Agent slot. Drafts
  share one dashed tile. The pair sensor follows the pointer and blinks while
  the Agent runs. This is not one of the ornamental effects the lock
  rules out: the sensor is the Agent's identity, and the blink only mirrors a
  running state the status indicator already shows. Both motions stop under
  reduced motion.
- **Waiting Agent tile (2026-09-28):** an Agent waiting on the person looks
  away and back, hops, and looks toward the conversation as it lands, then
  holds that pose. Like the blink, it mirrors the attention state the status
  indicator already shows. The aside pose stays under reduced motion, so
  waiting still reads differently from idle. Each silhouette caps how far its
  pair may look aside, so no bar leaves its backdrop.
- **An MCP App view can show in the side panel (2026-09-30):** an App that asks
  for picture-in-picture (`pip`) shows in the side panel rather than floating
  over the conversation, which stays the dominant surface. The side panel takes
  the inspector's place on wide screens and opens as the focus-managed drawer on
  phones, and it holds one view at a time. A frame cannot move without
  reloading, so the view reloads each time it moves. Its message keeps a "Shown
  in the side panel" note with a control that returns it, as the panel's close
  control and Esc do, and leaving the Session returns it to its message.

## Intentional departures introduced 2026-12

- **No brand in the desktop workspace (2026-12-02):** the mark and the
  wordmark left the top of the Agents panel in a browser tab, an installed
  window, and the macOS app alike, since the tab, the window, and the app
  already name the product. The panel opens on the Agents heading with its
  actions on the same line, and an environment label sits beside the heading.
  In the macOS app the panel keeps a clear top row for the window buttons and
  its actions move up into that row, except in full screen. The mobile header
  and the drawer are unchanged; the header still names the product when no
  Agent is selected.
