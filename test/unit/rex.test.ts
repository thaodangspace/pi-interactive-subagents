import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { attachCommand } from "../../src/backend/attach.ts";
import { probeRex, RexBackend, type RexCommand } from "../../src/backend/rex.ts";
import { cloneDefaultConfig, envOverrides, validateConfig, type ConfigWarning } from "../../src/config/schema.ts";
import { selectedLocalBackend } from "../../src/intertool/provider-id.ts";
import { FakeHcServer } from "../fixtures/fake-hc-server.ts";
import { selectBackend } from "../../src/runtime/runtime.ts";

const block = `block:${randomUUID()}`;
const child = `block:${randomUUID()}`;
const windowId = `window:${randomUUID()}`;
const who = { block_id: block, session_id: `session:${randomUUID()}`, instance_id: randomUUID(),
  principal: { transport: "unix" }, api_revision: 31, rex_version: "1.0.1" };
const env = { PATH: process.env.PATH, REX_BLOCK: block };
const run: RexCommand = async () => JSON.stringify(who);
const launch = { parent: block, name: "agent", cwd: "/tmp", argv: ["pi", "@/tmp/task file"],
  labels: { "interactive-subagents-parent": "p", "interactive-subagents-run": "r" },
  env: { PI_INTERACTIVE_SUBAGENT_RUN_DIR: "/tmp/r", SECRET_TOKEN: "not-for-rex", REX_BLOCK: block } };

test("auto selects reachable hc before Rex and Paseo, but pinned backends skip hc", async t => {
  const server = new FakeHcServer(() => ({ result: { version: "0.1.23", pid: 1, uptime_ms: 1, live: 0, finished: 0 } }));
  await server.start();
  t.after(() => server.stop());
  const config = cloneDefaultConfig();
  config.herdrCore.socketPath = server.socketPath;
  const both = { ...env, PASEO_AGENT_ID: "invalid" };
  let calls = 0;
  const unexpected = async () => { calls++; return ""; };
  const selected = await selectBackend(config, both, "p", [], unexpected, unexpected);
  assert.equal(selected.backend.socketPath, server.socketPath);
  assert.equal(selected.prerequisites.available, true);
  assert.equal(calls, 0);
  const pinned = await selectBackend({ ...config, backend: "rex" }, both, "p", [], run);
  assert.ok(pinned.backend instanceof RexBackend);
  const pinnedPaseo = await selectBackend({ ...config, backend: "paseo" }, both, "p", [], run);
  assert.equal(pinnedPaseo.prerequisites.reason, "paseo_unavailable");
  assert.equal(server.requests.length, 1);
  server.setHandler(() => ({ result: { version: "0.1.1" } }));
  const old = await selectBackend(config, both, "p", [], run);
  assert.ok(old.backend instanceof RexBackend);
});

test("auto falls back to Rex for unreachable hc; hc-only and child mode never probe Rex", async () => {
  const config = cloneDefaultConfig();
  const selected = await selectBackend(config, { ...env, HC_TERMINAL_SOCKET: "/not-real" }, "p", [], run);
  assert.ok(selected.backend instanceof RexBackend);
  let calls = 0;
  const unexpected = async () => { calls++; return ""; };
  await selectBackend(config, { PATH: env.PATH }, "p", [], unexpected);
  await selectBackend({ ...config, backend: "herdr-core" }, env, "p", [], unexpected);
  await selectBackend(config, { ...env, PI_INTERACTIVE_SUBAGENT: "1" }, "p", [], unexpected);
  assert.equal(calls, 0);
  assert.equal(validateConfig({ backend: "rex" }, "global").value.backend, "rex");
  assert.equal(envOverrides({ PI_INTERACTIVE_SUBAGENTS_BACKEND: "herdr-core" }).value.backend, "herdr-core");
  assert.equal(validateConfig({ backend: "bad" }, "project").warnings.length, 1);
});

test("unsupported or stale Rex warns once in auto and fails closed when pinned", async () => {
  const config = cloneDefaultConfig();
  for (const command of [async () => "{", async () => JSON.stringify({ ...who, block_id: child }),
    async () => JSON.stringify({ ...who, api_revision: 30 }), async () => { throw new Error("timeout"); }]) {
    const warnings: ConfigWarning[] = [];
    const auto = await selectBackend(config, env, "p", warnings, command);
    assert.equal(warnings.length, 1);
    assert.ok(!(auto.backend instanceof RexBackend));
    const explicit = await selectBackend({ ...config, backend: "rex" }, env, "p", [], command);
    assert.equal(explicit.prerequisites.reason, "rex_unavailable");
    assert.equal(explicit.prerequisites.available, false);
  }
  await assert.rejects(probeRex(run, undefined));
});

test("launch is scoped, redacted and never retried; stale ownership prevents mutation", async () => {
  let current = who;
  const calls: string[][] = [];
  const command: RexCommand = async args => {
    calls.push(args);
    if (args[0] === "window") return JSON.stringify({ block_ids: [child], window_id: windowId });
    return JSON.stringify(current);
  };
  const backend = new RexBackend(command, await probeRex(command, block), "p");
  await assert.rejects(backend.launch({ ...launch, parent: child }));
  await assert.rejects(backend.launch(launch, AbortSignal.abort()));
  const terminal = await backend.launch(launch);
  const windows = calls.filter(args => args[0] === "window");
  assert.equal(windows.length, 1);
  const args = windows[0]!;
  assert.ok(args.includes("--focus=false") && args.includes("--shell=none"));
  assert.ok(!args.join(" ").includes("not-for-rex") && !args.join(" ").includes(block));
  assert.deepEqual(args.slice(args.indexOf("--") + 1), launch.argv);
  assert.equal(attachCommand(child), `rex block focus -s ${child} ${child}`);
  assert.equal(attachCommand("abc"), "hc attach abc");
  const other = new RexBackend(command, backend.context, "other");
  other.restore({ labels: terminal.labels, terminal: child, runId: "r", runDir: "/tmp/r", cwd: "/tmp", terminalName: "agent" });
  await assert.rejects(other.kill(child), /unverified/);
  current = { ...who, instance_id: randomUUID() };
  await assert.rejects(backend.kill(child), /server changed/);
  assert.ok(!calls.some(args => args.includes("close")));
  assert.equal(selectedLocalBackend(backend, {}), false);
  assert.equal(selectedLocalBackend({}, { provider: "hc-local" }), true);
});

test("ambiguous launch never retries and a malformed listing never implies exit", async () => {
  let launches = 0;
  const backend = new RexBackend(async args => {
    if (args[0] === "window") { launches++; throw new Error("timeout"); }
    return run(args);
  }, await probeRex(run, block), "p");
  await assert.rejects(backend.launch(launch), /outcome unknown/);
  assert.equal(launches, 1);
  backend.restore({ terminal: child, terminalName: "agent", cwd: "/tmp", runDir: "/tmp/r", runId: "r", labels: {
    ...launch.labels, rexInstance: who.instance_id, rexBlock: child, rexWindow: windowId, rexSession: who.session_id,
  } });
  await assert.rejects(backend.tryGet(child), /invalid block list/);
});
