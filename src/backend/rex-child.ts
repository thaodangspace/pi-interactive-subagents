import { renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Publish only terminal observations; session JSONL remains authoritative. */
export function rexChildTerminal(env: NodeJS.ProcessEnv) {
  const paseo = env.PI_INTERACTIVE_SUBAGENT_PASEO;
  const file = path.join(env.PI_INTERACTIVE_SUBAGENT_RUN_DIR!, paseo ? "paseo-state.json" : "rex-state.json");
  let turn = 0;
  let session: string | undefined;
  let working = false;
  let kind: string | null = null;
  function snapshot() {
    return { block: paseo || env.REX_BLOCK, session, turn, status: {
      state: kind ? "blocked" : working ? "working" : "idle", kind, message: "",
    } };
  }
  function publish() {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(snapshot()), { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  }
  return {
    observe: async () => snapshot(),
    labelSession(value: string) { if (session !== value) { session = value; publish(); } },
    start() { working = true; publish(); },
    prompt(value: string | null) { kind = value; publish(); },
    settle() { working = false; kind = null; turn++; publish(); },
  };
}
