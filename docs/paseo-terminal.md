# Paseo Terminal backend

Use `PI_INTERACTIVE_SUBAGENTS_BACKEND=paseo` or start Pi as a local Paseo agent
in auto mode when neither hc nor Rex is available. A ready hc takes priority
even inside Paseo. This backend opens workspace terminals, not native agents.
Requires matching CLI and daemon 0.21.x (>= 0.21.3), a POSIX shell supporting exec, and Node with
process.execve installed under shell-safe paths. Use Pi profile authentication:
arbitrary parent environment variables (including API keys) are not forwarded.
After an ambiguous launch inspect the workspace before retrying.

## Reproduce

In a disposable local Paseo workspace with `PASEO_WORKSPACE_ID` set, run from the extension root:

```sh
TEST_PASEO_TERMINAL=1 TEST_PI_BIN="$(command -v pi)" node --test test/integration/paseo-terminal.test.ts
```

The test creates a real terminal, uses an isolated Pi profile, starts interactive Pi without a task and kills only its identified terminal. No model call. Ordinary runs skip it. Tested on macOS with Paseo CLI 0.21.3 and Pi 1.10.0.

## Observed contract

- `terminal create --workspace ... --cwd ... --name ... --json` returns id, workspaceId, cwd and name. List by workspace, never by current focus. The shell receives PASEO_TERMINAL_ID and PASEO_WORKSPACE_ID. Compare canonical cwd (`/tmp` may resolve to `/private/tmp`).
- There is no argv option on create. Send a literal `exec` of a private one-use launcher, then Enter. The launcher verifies terminal ID, workspace and cwd before invoking Pi without shell interpolation. Interactive `session_start` reported a TTY, child marker, only `read`, and an intact argument containing spaces, `$HOME` and a semicolon. This does not establish a sandbox.
- `capture --json` returns terminalId and lines. A separate RPC probe returned get_state successfully and received SIGINT from `send-keys <id> C-c`; the terminal disappeared after exit. Explicit kill also removed the interactive probe. List does not report exit code, turn status or policy readiness. Never infer success from disappearance or screen output.

## Lifecycle

The parent checks the local server, agent and workspace and grants argv through
a private one-use directory after the launcher identifies its terminal and cwd.
Child observations are stored in paseo-state.json. Results come from session JSONL.
The default cleanup is remove; use keep for follow-up. Human takeover is manual
in Paseo. Focus, concurrent children, restart and model-backed turns are not
covered by the live transport test.

## Native cards (Paseo 0.21.3+)

Cards are enabled by default when the parent runs as a Paseo agent; set
PI_INTERACTIVE_SUBAGENTS_PASEO_UI=0 on the parent to opt out. With hc selected,
PASEO_AGENT_ID must also be present. The child stays in hc; the local Paseo
daemon needs access to the same run directory. Use hc attach for takeover.
The single-task
`subagent` alias uses the same executor and policies. If another tool already
owns that name, use the original tools without cards. For the Paseo Terminal backend, during session startup
the local daemon may not list the new parent yet. Tool discovery can proceed
in that case, but restore is disabled and launch must verify the parent first.

Paseo maps the alias to a sub_agent timeline item. For background work its
adapter polls status.json in the private run directory. A subagent-notify
message replaces, rather than duplicates, the result notification for replay.
Only transcript files within the run's sessions directory are linked. Treat
the child transcript as visible to anyone with access to the parent UI.
The adapter cannot distinguish blocked from running or reopen a settled card
for follow-up. Batch and chain continue to use the original tools.
