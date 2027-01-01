# Create an Agent on Claude Code

A Claude Code Agent is an Agent of harness-gw's `acp` runtime: its own
sandbox, whose home holds its instructions, settings, custom agents, and
skills. Create it with the `create_agent` tool of the `harness-gw` MCP server
(`mcp__harness-gw__create_agent`). Never write a file into your own home to
make an Agent: such a file changes you, not a new Agent.

This reference has no rename step and no stamp step. The gateway names the new
Agent's sandbox and stamps it with this Session.

1. Draft the new Agent's starting files from the confirmed definition. Each
   path is relative to the new Agent's home. The tool refuses `..`, an absolute
   path, more than 64 files, and a file over 512 KiB.
   - `CLAUDE.md`: the confirmed instructions. Claude Code loads them in every
     Session.
   - `.claude/settings.json`: least-privilege permissions, and `model` only
     when the operator named a model:

     ```json
     {
       "permissions": {
         "allow": ["Read", "Glob", "Grep"],
         "deny": ["Bash", "WebFetch"]
       }
     }
     ```

     Allow `Edit`, `Write`, `Bash(<command>)`, or `WebFetch(domain:<host>)`
     only when the confirmed definition needs them. Never set `defaultMode`.

   - `.claude/agents/<name>.md`: one custom agent for each role the definition
     names, with `name` and `description` in its frontmatter and a `tools` list
     when the role needs fewer tools. AOS offers each one as the Session's
     agent setting.
   - `.claude/skills/<name>/SKILL.md`: each skill the definition gives, with
     its `description` in the frontmatter.

2. Call `create_agent` once, with the confirmed name, the one-sentence
   description, and the files. The person in this Session approves the call
   in AOS. If they deny it, ask them before you call it again.
3. The result names the new Agent's id. When the call fails, or its result
   does not say the Agent is ready, do not call it again: you cannot list
   Agents here, and a second call makes a second Agent. Tell the operator what
   the result said.

The new Agent uses the credential and model defaults the operator gave every
Agent; never put a credential, token, or key into a file. It has no `aos-ui`
tools, because the `acp` runtime serves no MCP Apps.
