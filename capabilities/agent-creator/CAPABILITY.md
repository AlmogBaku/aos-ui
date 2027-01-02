---
id: agent-creator
version: 0.1.1
tags: [infra]
summary: The Agent behind AOS's New Agent. It interviews the person, agrees on a design, and builds the Agent as an aos capability.
depends:
  capabilities: [capability-lifecycle]
  preferred: [kb, AlmogBaku/aos-desktop-control/desktop]
---

# agent-creator — installer's briefing

One agent, {{agent: agent-creator}}, with one skill of its own. The person reaches it only through **New Agent** in
aos-ui, which must already run on this harness. Written for Hermes: on another harness, stop and point to
`shared/install/` in the aos-ui repository.

Only one creator may exist. Look for `role: creator` in `~/.hermes/profiles/*/profile.yaml` first. A profile that has it
was set up by hand: show it, ask whether to adopt it, and on a yes adopt it (`--adopted agent-creator=<its name>`), keep its
Sessions, model and working folder, and replace its old creator skill link and the skill's name in its `SOUL.md`. Links
that another entry records for it move to this one.

1. **The marker.** aos-ui finds the creator by it, and no command sets it. Merge into the profile's `profile.yaml`, keeping
   every key there, and raise each revision by one (from 0 when absent):
   ```yaml
   ui_meta:
     aos: {role: creator}
     hermes-bots: {hidden: true}
   _ui_meta_revisions: {aos: 1, hermes-bots: 1}
   ```
   Everything in `ui_meta.aos` reaches the browser: never a path or a token.
2. **The chat.** The creator copies both to every Agent it builds, so it needs them itself: `mcp_servers.aos-ui.url`, and
   the AOS note `platform_hints.acp.append`, each with the default profile's value.
3. **Tools.** `platform_toolsets.acp` holds at least `clarify`, `skills`, `terminal` and `file`: it builds with the
   `hermes` and `aos-cap` commands. A list that names one MCP server must name them all.
4. **Folder and model.** An absolute `terminal.cwd` that exists. A new profile has no model login: the person runs
   `hermes -p <profile> auth add`. Never copy another profile's tokens.
5. **With desktop:** follow that capability's briefing for this agent, add `desktop` to the tool list when the list names
   MCP servers. Leave it a local browser too, whichever this machine already has, such as Chrome, Firefox or Camoufox
   (camoucat), through the harness's browser tool or its own code. It is faster, and the desktop skill says when to use which.
6. **Check.** `hermes -p <profile> skills list` shows `agent-creator` and `capability-build`; aos-ui shows **New Agent**,
   and the first message there is one short question.
