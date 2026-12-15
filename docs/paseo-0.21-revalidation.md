# Paseo Native 0.21.3 — Phase 1 revalidation plan

**Decision: still blocked.** This supplements [the compatibility gate](paseo-compatibility.md), not a replacement for the Dec 08 spec or eight-phase plan linked there. No runtime changes or live tests are authorized by this document.

## Evidence from the exploratory CLI runs

- CLI 0.21.3 launched Pi in the caller workspace, linked `ParentAgentId`, forwarded a test variable and preserved conversation context across `send`. `wait`, `logs` and `archive` worked. This does not identify the running daemon build or establish result authority.
- With a temporary user-profile extension, `setActiveTools(['read'])` alone still left delegation tools visible to the child. A `tool_call` hook denied a test read. With `PI_INTERACTIVE_SUBAGENT=1` as well, the observed provider requests declared only `read`, including on follow-up. The prompt marker persisted. These were separate trials, not a fail-closed launch test.
- The trials used an existing profile and initial prompts. They cannot prove what happens before hooks run, when hooks fail, or through alternate interfaces. Do not ship this bootstrap or repeat the profile installation.

## 1A — Offline comparison (next work item)

1. Record separate CLI, daemon, protocol, Pi provider and Pi runtime versions plus source revisions or artifact hashes. Mark unknowns explicitly. Keep the 0.19.3 fixtures intact; add versioned evidence under `test/fixtures/paseo-contract/` following the existing licensing rules.
2. Trace native create, start, resume and send through the actual schema and launch builder, including environment inheritance, project trust, tool registration, MCP injection and the earliest possible model request. Compare against **all six** requirements in the compatibility gate. For each, record source location, executable test, and proven/missing/unknown status. Do not infer native RPC limits solely from CLI help.
3. Extend `test/contract/paseo-contract.test.ts` and `test/unit/paseo-policy.test.ts` with version-specific cases. Reject unknown versions, missing or mismatched readiness, stale/replayed acknowledgements, widened tools and alternate delegation routes. Assert zero task deliveries on rejection. Fakes validate our decision logic, not daemon behavior.
4. From the extension root run `npm run test:contract`, `npm run typecheck` and `npm test`. Update the matrix in `docs/paseo-compatibility.md` without overwriting historical results. If any primitive is missing or unknown, stop and propose only the remaining upstream changes for separate approval.

## 1B — Isolated proof (separate opt-in only)

Use a disposable daemon, Pi profile, workspace and controlled model endpoint with request counting; agree on an explicit budget first. Never target the current workspace or user profile. Record only redacted assertions and clean up owned fixtures on every path.

- Create dormant children without task content. Require provider-observed, versioned readiness bound to child, launch and effective policy before delivery. Verify no model request before readiness, even with concurrent sends.
- Remove or break the policy extension, inject a project tool, change approval mode, replay another child's acknowledgement and disconnect during creation. Require zero task deliveries and zero model requests on each failed path; reconcile ambiguous creation without retrying it.
- For a valid read-only child verify the exact model payload and enforcement at execution, including MCP, delegation aliases and permission controls. Repeat after follow-up and resume. Check authoritative Pi JSONL identity, not `logs` text.

**Exit:** record PASS only with evidence for all six capabilities and isolated negative and positive tests. Otherwise keep BLOCKED. Passing tests for refusal alone are not approval to ship.

## Handoff after a passing gate

Resume the existing plan at Phase 2, reconciling newer Rex support first. Child mode and explicit choices take precedence; validate Paseo parent and workspace before auto-selection. Test conflicting Rex/Paseo markers and preserve existing Rex/hc behavior outside Paseo. Use native provider dispatch, not a synthetic terminal. Continue through shared dispatch, launch, JSONL settlement, controls, recovery and isolated release tests in order. No production selection until Phase 8.
