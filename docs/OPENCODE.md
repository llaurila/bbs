# OpenCode workflow

Start OpenCode from the repository root. Select `bbs-orchestrator` as the primary agent (or use `opencode --agent bbs-orchestrator` if supported by your installed CLI). Give it the complete implementation prompt; it should save it as docs/SPECIFICATION.md if absent. The other ten agents are specialists, not primary menu entries. Skills are loaded on demand. No model is pinned; choose the model in OpenCode. No default-agent override is installed.

Suggested kickoff: “Implement the BBS from the following specification. Use the bbs-orchestrator workflow, delegate to specialist agents, establish shared contracts and ownership before parallel edits, and run integration gates. Do not deploy or commit without my approval. [Paste specification here.]”

Agent and skill definitions follow the OpenCode project Markdown layout. Reviewer permissions use the current V2 format. Check `opencode --version` and the agent list locally; for older versions adapt reviewer permissions as needed. The reviewer's instructions prohibit editing independently of tool enforcement. No application scaffolding or dependency installation is included.
