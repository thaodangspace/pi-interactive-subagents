# Rex terminal backend for interactive Pi subagents

Status: Approved · Initial target: local Rex CLI/server 1.0.1, API revision 31

## User contract

Starting Pi inside a valid Rex pane makes Rex the default for new interactive subagents. Each child opens in a separate tab in the parent's Rex session without stealing focus. The user can inspect or take over the child directly. Outside Rex, existing herdr-core behavior remains unchanged. Installing Rex alone must not change routing.

V1 supports local Rex tabs only. No splits, remote execution, layout settings, new model-facing arguments, or migration of live children. Closing a tab ends the terminal; it does not imply a successful task.

## Selection and readiness

Add `backend: "auto" | "rex" | "herdr-core"` (default `auto`) to extension settings using existing configuration precedence and validation. Resolve once at parent session start, not per child. All single, batch, chain, sync and background launches share this selection.

| Setting | Condition | Behavior |
| --- | --- | --- |
| auto | No `REX_BLOCK` | Use existing hc readiness checks; do not invoke Rex. |
| auto | Valid parent block and supported Rex CLI/server | Use Rex even when hc is present. |
| auto | Rex context supplied but validation fails | Warn once with a safe reason; try hc before any launch. |
| rex | Rex context absent, stale or unsupported | Disable delegation with actionable diagnostic; never fallback. |
| herdr-core | Any | Use hc only; never probe Rex. |

Require a resolvable Pi invocation and a ready selected backend. Replace the hc-only registration prerequisite in `AGENTS.md` accordingly during implementation. Rex must work without hc installed or configured. If neither backend qualifies, retain fail-closed behavior. Show the selected backend and fallback reason in extension diagnostics.

Validate `REX_BLOCK` against `rex whoami --json` (exact full block ID, server instance and containing session available). Require a tested CLI/API contract. Bound probe time and response size. Never guess from a focused tab or a list of sessions. Revalidate parent identity and resolve its current session before launch. If context is lost after selection, report an error; never silently switch or retry a possibly successful spawn.

## Architecture and compatibility

- Implement `RexBackend` behind `src/backend/terminal-backend.ts`. Keep terminal transport separate from Pi orchestration. Audit hc-specific readiness, child observations, attach instructions, sweep and shutdown paths, not just `launch`.
- Reuse the local provider logic with the selected backend ID. Update `src/intertool` defaults, capability reporting, request matching and runtime run metadata together. Preserve legacy hc aliases and explicit hc semantics. Reject an explicit request for an unavailable backend rather than rerouting it. Leave external providers untouched.
- Persist actual backend and stable terminal identity per run. Records predating this field retain hc semantics. Route restored operations by recorded identity, never the current default. If unavailable, retain historical results and report live controls unavailable. Preserve existing reload/restart restrictions on follow-ups.
- Keep `ProviderHost` trust checks, scheduler admission, child mode, private pipe, session JSONL, result formatting and notifications unchanged. No direct terminal typing for follow-ups or permission dialogs.

## Rex adapter contract

Use the installed CLI with argument arrays, explicit full targets, bounded output and deadlines. Do not use private sockets, shell interpolation, or model-provided commands. CLI examples describe intent; confirm exact flags and JSON shapes in contract tests before enabling a version.

| Operation | Required semantics |
| --- | --- |
| Launch | `rex window new` targeting the verified parent session, `--focus=false`, explicit cwd and direct argv (`--shell=none`). Use a short non-sensitive agent label. Capture full window and block IDs from structured output. Never duplicate the parent's `REX_BLOCK` in the child. |
| Get/list/label | Combine Rex inspection with a private ownership index. Map to `TerminalSnapshot`; unknown exit codes remain null. Only confirmed absence returns null. Transport or schema errors are not absence. |
| Output | Bounded `rex capture` of the owned block for debugging only. Never infer completion, approvals or results from screen text. |
| Attach | Return exact Rex tab/pane navigation instructions, with an explicit focus action only when requested and unambiguous. Never target an arbitrary connected client. |
| Send/interrupt | Follow-ups use the existing child pipe. Interrupt uses a verified targeted interrupt primitive, not text injection. Never answer a blocked prompt. |
| Kill/remove | Terminate only the verified child block. Remove only an owned finished terminal; never close a whole session or a window containing unrelated panes. |

Rex can persist CLI environment overrides. Do not forward the full environment, credentials or task contents through Rex flags or labels. Use existing private run files and a minimal audited launch environment. If a secure direct launch cannot satisfy the Pi invocation contract, mark Rex unsupported pending a reviewed solution.

## Ownership and lifecycle

Store parent Pi session ID, run ID, server instance, window and block IDs plus required ownership labels atomically under existing private run permissions. Never adopt a tab by name, focus, age or position. Verify server and block ownership before reads or mutations. Fail closed on ambiguity, including a server restart. Do not sweep unrelated Rex tabs.

Terminal liveness and turn completion are distinct. A settled interactive child remains available for follow-up under the existing retention policy. Release scheduler slots according to existing settlement/exit rules, not a wait timeout. Reconcile confirmed exits against session JSONL before publishing exactly one result. A missing terminal without a valid settled result must not produce success. Retain the last known state on transient inspection failure and use bounded retries with a visible diagnostic. On ambiguous launch, reconcile by a verified run identity if possible; otherwise report uncertainty and never retry automatically. Shutdown and startup cleanup follow existing ownership and unfinished-run protections.

## Verification gates

1. **CLI contract spike:** in a disposable Rex session verify direct argv/cwd, focus preservation, immutable IDs, launch cancellation, exit vs disappearance, block-only termination, capture and child-side status/blocked observations. Document minimum supported version and any missing primitives. Do not enable auto-selection until these gates pass.
2. **Unit tests:** cover every selection row, both backends present, hc absent, mismatched inherited ID, malformed JSON, timeouts, explicit backend mismatch, legacy records and cross-parent denial.
3. **Integration:** start a fake Pi child in an isolated Rex fixture; verify parallel children get distinct tabs, parent focus stays unchanged, follow-up uses the pipe, blocked takeover works, manual close settles once, and cleanup preserves an unrelated pane. Simulate CLI loss after launch and verify no duplicate hc child. Never run against the developer's active session.
4. **Regression:** run typecheck, unit, hc contract/integration and package smoke tests. Document configuration, diagnostics, attach and fallback in README and update hc-only invariants before release.

Unverified Rex capabilities are release gates, not assumptions about the installed CLI.
