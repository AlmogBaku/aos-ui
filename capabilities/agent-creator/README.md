# agent-creator

The Agent behind **New Agent** in aos-ui. It asks what the new Agent should do, agrees on a design with you, and builds it.

| You have | Install | What you get |
|---|---|---|
| the [aos](https://github.com/AlmogBaku/aos) kit, on Hermes | ask your agent to install `AlmogBaku/aos-ui/agent-creator` | the creator as a capability: upgrades, removal, and your changes kept |
| no kit, or another harness | [`shared/install/PROMPT.md`](https://github.com/AlmogBaku/aos-ui/blob/main/shared/install/PROMPT.md) | the same skill, linked by hand |

It works better with two other capabilities, and without them too:

- **kb**: it checks what your knowledge bases already say before it asks you.
- **[desktop](https://github.com/AlmogBaku/aos-desktop-control)**: it opens the sites the new Agent will work with, in a
  browser you can watch and take over, and offers the new Agent one when its work needs it.

The skill is plain Markdown with no kit slots, because both installs use the same files.
