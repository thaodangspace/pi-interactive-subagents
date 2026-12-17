import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { RexBackend, rexCommand } from "../../src/backend/rex.ts";
import { pipeNameFor } from "../../src/child/pipe-protocol.ts";
import { pipeClientFor } from "../../src/child/pipe-transport.ts";
import { cloneDefaultConfig } from "../../src/config/schema.ts";
import { selectBackend } from "../../src/runtime/runtime.ts";

// Exercise the actual child entry and pipe without making any model requests.
const fake = `
import child from ${JSON.stringify(new URL("../../child.ts", import.meta.url).href)};
const events = {};
const context = { sessionManager: { getSessionFile: () => null }, isIdle: () => true };
child({ on(k, fn) { events[k] = fn; }, sendUserMessage(text) {
  events.turn_start({}, context);
  if (text === 'prompt') events.ui_prompt_start({kind:'permission'});
  else events.agent_settled({aborted:false});
} });
await events.session_start({}, context);
events.turn_start({}, context);
console.log('fixture-ready');
await events.agent_settled({aborted:false});
setInterval(() => {}, 1000);
`;

test("isolated Rex tabs, real child observations, follow-up and block-only cleanup", {
  skip: process.env.TEST_REX !== "1", timeout: 45000,
}, async t => {
  const run = rexCommand(process.env);
  const session = (await run(["new", "--shell=none", "--", "/bin/sleep", "90"])).trim();
  assert.match(session, /^session:[a-f0-9-]{36}$/);
  t.after(async () => { await run(["session", "kill", session]); });
  const inspect = async () => JSON.parse(await run(["session", "inspect", session, "--json"]));
  const initial = await inspect();
  const block = initial.windows[0].focused_block_id;
  const env = { ...process.env, REX_BLOCK: block, HC_TERMINAL_SOCKET: "" };
  const selected = await selectBackend({ ...cloneDefaultConfig(), backend: "rex" }, env, "fixture-parent", []);
  assert.ok(selected.backend instanceof RexBackend, selected.prerequisites.message);
  assert.ok(selected.prerequisites.available, selected.prerequisites.message);
  const backend = selected.backend;
  async function launch() {
    const dir = await mkdtemp(path.join(tmpdir(), "rex-subagent-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const child = randomUUID();
    const pipe = pipeNameFor(dir, child);
    const terminal = await backend.launch({ parent: block, name: "fixture", cwd: dir,
      argv: [process.execPath, "--input-type=module", "-e", fake],
      labels: { "interactive-subagents-parent": "fixture-parent", "interactive-subagents-run": child },
      env: { PI_INTERACTIVE_SUBAGENT: "1", PI_INTERACTIVE_SUBAGENT_PIPE: pipe, PI_INTERACTIVE_SUBAGENT_RUN_DIR: dir },
    });
    return { address: terminal.address, client: pipeClientFor(dir, child, pipe) };
  }
  const [a, b] = await Promise.all([launch(), launch()]);
  assert.notEqual(a.address, b.address);
  assert.equal((await inspect()).active_window_id, initial.active_window_id);
  for (let n = 0; n < 60 && (await backend.get(a.address)).turn === 0; n++) await delay(150);
  assert.match((await backend.read(a.address)).text, /fixture-ready/);
  assert.equal((await backend.get(a.address)).turn, 1);
  await a.client.followUp("second", false);
  assert.equal((await backend.get(a.address)).turn, 2);
  await a.client.followUp("prompt", false);
  assert.equal((await backend.get(a.address)).status?.state, "blocked");
  await assert.rejects(a.client.followUp("no", false));
  await assert.rejects(backend.interrupt(a.address));
  await assert.rejects(backend.kill(a.address, { settledTurn: 2 }), /no longer idle/);
  await backend.kill(a.address);
  assert.equal(await backend.tryGet(a.address), null);
  await backend.remove(a.address);
  assert.ok(await backend.get(b.address));
  await backend.kill(b.address, { settledTurn: 1 });
  assert.equal(await backend.tryGet(b.address), null);
  assert.equal((await inspect()).windows[0].focused_block_id, block);
});
