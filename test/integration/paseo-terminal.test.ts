import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import { PaseoBackend, paseoCommand, probePaseo } from "../../src/backend/paseo.ts";
import { CHILD_ENV } from "../../src/child/child-command.ts";

const exec = promisify(execFile);
async function terminal(...args: string[]) {
  const { stdout } = await exec("paseo", ["terminal", ...args, "--json"], { timeout: 6000 });
  return JSON.parse(stdout);
}

// Live transport probe only. No task, no model, no changes to the installed Pi profile.
test("Paseo terminal: private launcher, interactive Pi tool selection and scoped cleanup", {
  skip: process.env.TEST_PASEO_TERMINAL !== "1", timeout: 45000,
}, async () => {
  const workspace = process.env.PASEO_WORKSPACE_ID;
  assert.ok(workspace);
  const pi = process.env.TEST_PI_BIN;
  assert.ok(pi && pi.startsWith("/"), "set TEST_PI_BIN to an absolute Pi executable");
  const dir = await mkdtemp("/tmp/pi-paseo-terminal-");
  const name = `pi-probe-${randomUUID()}`;
  const list = () => terminal("ls", "--workspace", workspace);
  const owns = (t: any) => t.workspaceId === workspace && t.name === name && t.cwd === dir;
  let id: string | undefined;
  try {
    const run = paseoCommand(process.env);
    const context = await probePaseo(run, process.env);
    const backend = new PaseoBackend(run, context, "test", process.env);
    await writeFile(join(dir, "probe.ts"), `import { writeFileSync } from 'node:fs';
export default function(pi) {
  pi.on('session_start', () => {
    writeFileSync(${JSON.stringify(join(dir, "ready"))}, JSON.stringify({
      tools: pi.getActiveTools(), child: process.env.PI_INTERACTIVE_SUBAGENT,
      tty: process.stdin.isTTY, literal: process.argv.includes('literal $HOME ; spaces')
    }), {mode: 0o600, flag: 'wx'});
  });
}`, { mode: 0o600 });
    const argv = ["--no-session", "--no-extensions", "--no-skills", "--tools", "read", "-e", join(dir, "probe.ts"),
      "--append-system-prompt", "literal $HOME ; spaces"];
    const snapshot = await backend.launch({
      name, cwd: dir, argv: [pi, ...argv], parent: context.agent,
      labels: { "interactive-subagents-parent": "test", "interactive-subagents-run": name },
      env: { HOME: process.env.HOME!, PATH: process.env.PATH!, PI_CODING_AGENT_DIR: join(dir, "profile"),
        [CHILD_ENV.marker]: "1", [CHILD_ENV.runDir]: dir },
    });
    id = snapshot.labels.paseoTerminal;
    const deadline = Date.now() + 15000;
    for (;;) {
      const ready = await readFile(join(dir, "ready"), "utf8").catch((err) => {
        if (err.code !== "ENOENT") throw err;
      });
      if (ready) {
        assert.deepEqual(JSON.parse(ready), { tools: ["read"], child: "1", tty: true, literal: true });
        break;
      }
      assert.ok(Date.now() < deadline, "no Pi session_start; never retry an ambiguous launch");
      await delay(200);
    }
    await backend.read(snapshot.address);
    await backend.kill(snapshot.address);
    assert.equal(await backend.tryGet(snapshot.address), null);
  } finally {
    try {
      const matches = (await list()).filter((t: any) => owns(t) && (!id || t.id === id));
      assert.ok(matches.length <= 1, "ambiguous probe ownership");
      if (matches.length) {
        const target = matches[0].id;
        assert.match(target, /^[0-9a-f-]{36}$/);
        await terminal("kill", target);
        assert.ok(!(await list()).some((t: any) => t.id === target));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
