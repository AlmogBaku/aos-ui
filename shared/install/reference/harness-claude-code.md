# Install AOS UI into Claude Code

Claude Code Agents run behind harness-gw's `acp` runtime. Each Agent is a
Kubernetes sandbox whose home holds its Claude Code files; harness-gw's
`docs/runtimes/acp.md` describes the deployment. The runtime serves no MCP
Apps, so this installation registers no `aos-ui` tools server: skip step 1 of
the prompt.

## Install a skill into an Agent

An Agent's pod has its sandbox's name. Copy the skill directory into the
Agent's home, then check it is there. A Session opened after the copy offers
the skill.

```bash
kubectl -n <namespace> exec <agent> -- mkdir -p /home/agent/.claude/skills
kubectl -n <namespace> cp <checkout>/shared/<skill> \
  <agent>:/home/agent/.claude/skills/aos-<skill>
kubectl -n <namespace> exec <agent> -- ls /home/agent/.claude/skills/aos-<skill>
```

Do not install `aos-invite-link`: the reference deployment closes the
gateway's operator listener to every pod, the Agents included.

## Install the creator (only if asked)

The creator is the sandbox annotated `harness-gw.dev/role: creator`;
harness-gw's `examples/acp/agents.yaml` holds one, `agent-creator`. The gateway
gives it the `create_agent` tool only when its configuration sets
`runtime.template`.

1. Install `capabilities/agent-creator/agents/agent-creator/skills/agent-creator`
   into it as the skill `agent-creator`, as above.
2. Give it its instructions in its home's `CLAUDE.md`, only when the file is
   absent:

   ```bash
   kubectl -n <namespace> exec agent-creator -- test ! -e /home/agent/CLAUDE.md
   kubectl -n <namespace> exec agent-creator -- sh -c 'printf "%s\n" \
     "You are AOS'\''s Agent creator. Load and follow the agent-creator skill. Never introduce yourself or mention slash commands." \
     > /home/agent/CLAUDE.md'
   ```

The creator has no aos capability kit, so it builds each Agent directly.
AOS shows **New Agent** once the gateway lists the creator.
