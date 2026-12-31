---
title: Launch a coding agent during a gateway outage
description: Resume a coding agent with your existing subscription when the first-party LLM gateway is unavailable.
---

Start a direct coding-agent session from your existing worktree using the
updated [coding-agent wrappers](packages/dotfiles/README.md#agent-wrappers).

1. Quit the blocked agent and open a shell in the same worktree.
2. On macOS, Linux, Windows fish, or Git Bash, run `NO_GATEWAY=1 codex resume`
   or `NO_GATEWAY=1 claude --resume`. In
   [Windows PowerShell](packages/dotfiles-windows/README.md#agent-wrappers),
   run `agent-direct codex resume` or `agent-direct claude --resume`.
3. When the gateway is available again, quit the direct session and resume with
   your usual command. Gateway tracing and spend attribution resume with the
   proxied launch.

## Related

- [LLM stack](/explanation/llm-stack/#workstation-routing)
