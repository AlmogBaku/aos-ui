# Create an Agent on Hermes

A Hermes Agent is a **profile**: its own directory under
`~/.hermes/profiles/<id>/` with `config.yaml`, `.env`, `SOUL.md`, and
`skills/`. Drive every change through the `hermes` CLI; never hand-edit
`config.yaml` or `cron/jobs.json`.

Pass every user-supplied value in single quotes, writing each `'` inside it
as `'\''`.

1. Name this Session after the confirmed Agent name. Skip this step when
   `$HERMES_SESSION_ID` is empty:

   ```bash
   if [ -n "$HERMES_SESSION_ID" ]; then
     hermes sessions rename -- "$HERMES_SESSION_ID" '<name>'
   fi
   ```

2. Check the id is free: `hermes profile list`. Ids are lowercase letters,
   digits, and hyphens.
3. Create the profile without copying anything from the creator:

   ```bash
   hermes profile create <id> --no-alias --description '<one-sentence purpose>'
   ```

   Never pass `--clone`, `--clone-all`, or `--clone-from`.

   Give it the AOS UI tools, which a profile never inherits, at the address your
   own profile uses:

   ```bash
   hermes -p <id> config set mcp_servers.aos-ui.url "$(hermes config get mcp_servers.aos-ui.url)"
   hermes -p <id> mcp test aos-ui    # must list present_artifact
   ```

   If your own profile has no `aos-ui` server, skip these two and tell the
   operator the new Agent will have no charts, maps, stats, or Artifacts.

   AOS creates every Session as the `acp` platform, so the Agent's note and
   tool list both live under `acp`. Copy your own AOS note in either case. It
   tells the Agent what AOS renders and how to show files there:

   ```bash
   hermes -p <id> config set platform_hints.acp.append "$(hermes config get platform_hints.acp.append)"
   ```

   If your own profile prints no note, tell the operator the new Agent has none.

   Build the Agent's tool list from the confirmed definition; never copy your
   own, which holds the terminal and file tools you need to build Agents. Name
   each toolset the definition grants, and always `clarify`, which lets the
   Agent ask the person questions; add `skills` when you link it skills. A list
   that names any MCP server lets in only the servers it names: then name
   `aos-ui` and every other MCP server you register for this Agent, here or
   later (`hermes -p <id> mcp list`), or they stay out of its AOS Sessions.
   Never set an empty list, which would leave it no tools:

   ```bash
   hermes -p <id> config set platform_toolsets.acp '[clarify, <toolset>, …]'
   hermes -p <id> config get platform_toolsets.acp
   ```

   Give it the folder it works in, an absolute path to a directory that exists.
   AOS lists and creates its Sessions only with one: a relative value, or none,
   gives it no folder. Use the folder the operator confirmed, and ask for one if
   the interview named none:

   ```bash
   hermes -p <id> config set terminal.cwd '<absolute-path>'
   ```

   Hermes ignores the skills a project keeps in `.agents/skills` or
   `.hermes/skills` until its folder is trusted. When the Agent's folder, or the
   Git repository it sits in, has any, name them and ask the operator whether
   the Agent should use them. Say that skills added there later are trusted
   too. Only after a yes:

   ```bash
   hermes -p <id> skills trust '<repository-root>'
   ```

4. Stamp the profile with this Session's id, so AOS retires the draft. Skip
   this step when `$HERMES_SESSION_ID` is empty. No `hermes` command sets it:
   edit `~/.hermes/profiles/<id>/profile.yaml` (not `config.yaml`) with your
   file tool, keeping every key already there, so that it holds:

   ```yaml
   ui_meta:
     aos:
       creatorSessionId: <the value of $HERMES_SESSION_ID>
   _ui_meta_revisions:
     aos: <one more than before, or 1 if absent>
   ```

   Raising the revision makes Hermes refuse an icon write AOS prepared before
   yours, which would otherwise erase the stamp. Read the file back to check
   both keys.

5. Write the confirmed instructions to `~/.hermes/profiles/<id>/SOUL.md`,
   replacing the seeded default. Persona and instructions belong there; Hermes
   reads no other persona file.
6. Link each approved skill; never copy it:

   ```bash
   ln -s <skill-dir> ~/.hermes/profiles/<id>/skills/<skill-name>
   ```

7. Set only operator-approved configuration, through the CLI:

   ```bash
   hermes -p <id> config get <dotted.key>      # the key must exist
   hermes -p <id> config set <dotted.key> <value>
   ```

   Change `model.default` only when the operator named a model.

8. Leave tool progress on, which AOS needs: with `display.tool_progress` set
   to `off`, Hermes streams no tool calls live, and they appear in AOS only
   after a reload. It defaults to `all`; set it back only if it was changed:

   ```bash
   hermes -p <id> config set display.tool_progress all
   ```

9. Verify: `hermes profile show <id>`, `hermes -p <id> skills list`,
   `hermes -p <id> config get display.tool_progress`, which prints `all` or
   nothing, and `hermes -p <id> config get terminal.cwd`, which prints the
   absolute folder.

10. Smoke-test with a clean environment. Run from inside a Hermes session,
   `hermes -p <id> chat -q …` inherits that session's `HERMES_*` variables and fails
   with `invalid_params`, even for profiles that work. Use
   `env -i HOME=$HOME PATH=$PATH USER=$USER LANG=C.UTF-8 TERM=dumb hermes -p <id> chat -q '<ask>' -Q`.
   When you test outbound steps (email, invites), put a PATH shim in front that logs and
   refuses the send verb. The shim proves the approval gate held and that the send
   command is well-formed, without anything leaving the machine.
11. OAuth MCP servers that only offer browser PKCE (for example Riverside) cannot finish
   from the agent: `mcp add --auth oauth` in a non-interactive shell refuses to save, so
   set `mcp_servers.<name>.url` and `.auth oauth` through `config set`, and have the
   operator run `hermes -p <id> mcp login <name>` in their own terminal.

A new profile is visible in AOS by default. `hermes profile create` tells a
running gateway to serve it; if AOS does not list it within a minute, tell the
operator to restart the Hermes gateway.
