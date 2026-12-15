import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { CHILD_ENV } from "../child/child-command.ts";
import { InteractiveSubagentError } from "../core/error.ts";
import type { TerminalBackend, TerminalLaunch, TerminalSnapshot } from "./terminal-backend.ts";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function id(value: unknown, prefix: string): value is string {
  return typeof value === "string" && value.startsWith(prefix) && uuid.test(value.slice(prefix.length));
}
function unavailable(reason: string): never {
  throw new InteractiveSubagentError("unavailable", `Rex: ${reason}`);
}
const exec = promisify(execFile);
export type RexCommand = (args: string[]) => Promise<string>;
export function rexCommand(env: NodeJS.ProcessEnv): RexCommand {
  return async args => {
    try {
      return (await exec("rex", ["--autostart=false", "--timeout=3s", ...args], {
        env, timeout: 4500, maxBuffer: 1024 * 1024, encoding: "utf8",
      })).stdout;
    } catch {
      // exec errors may contain argv and env overrides. Never expose them.
      return unavailable(`command failed (${args[0]}); check the local Rex CLI and server`);
    }
  };
}
async function json(run: RexCommand, ...args: string[]) {
  const raw = await run(args);
  try { return JSON.parse(raw); } catch { return unavailable("invalid CLI response"); }
}
export async function probeRex(run: RexCommand, block: string | undefined, checkClient = true) {
  if (!id(block, "block:")) return unavailable("start Pi in a local Rex pane");
  if (checkClient) {
    const client = await json(run, "version", "--json");
    if (client?.rex_version !== "1.0.1" || client.api_revision !== 31) return unavailable("requires Rex CLI 1.0.1, API 31");
  }
  const who = await json(run, "whoami", "--json");
  if (who?.block_id !== block || !id(who.session_id, "session:") || !id(who.instance_id, "") ||
      who.principal?.transport !== "unix" || who.api_revision !== 31 || who.rex_version !== "1.0.1") {
    return unavailable("invalid pane or unsupported server (requires local Rex 1.0.1, API 31)");
  }
  return { block, session: String(who.session_id), instance: String(who.instance_id) };
}
type Context = Awaited<ReturnType<typeof probeRex>>;
type Owned = { snapshot: TerminalSnapshot; dir: string };

export class RexBackend implements TerminalBackend {
  readonly id = "rex";
  readonly socketPath = null;
  readonly #owned = new Map<string, Owned>();
  readonly run: RexCommand;
  readonly context: Context;
  readonly parentId: string;
  constructor(run: RexCommand, context: Context, parentId: string) {
    this.run = run;
    this.context = context;
    this.parentId = parentId;
  }
  launchLabels() { return {}; }
  async current() {
    const current = await probeRex(this.run, this.context.block, false);
    if (current.instance !== this.context.instance) return unavailable("server changed; reload Pi");
    return current;
  }
  async launch(request: TerminalLaunch, signal?: AbortSignal) {
    const { session, instance, block } = await this.current();
    const dir = request.env[CHILD_ENV.runDir];
    if (request.parent !== block || request.labels["interactive-subagents-parent"] !== this.parentId || !dir) {
      return unavailable("invalid launch ownership");
    }
    // Rex persists overrides. Only pass child protocol fields and safe paths.
    const overrides = ["--env", "PI_INTERACTIVE_SUBAGENT_REX=1"];
    for (const key of [...Object.values(CHILD_ENV), "PATH", "PI_CODING_AGENT_DIR", "PI_MODEL", "PI_PROVIDER", "PI_SESSION_ID", "PI_SESSION_FILE", "PI_REASONING_LEVEL"]) {
      if (request.env[key] !== undefined) overrides.push("--env", `${key}=${request.env[key]}`);
    }
    signal?.throwIfAborted();
    let result;
    try {
      result = await json(this.run, "window", "new", "-s", session, request.name, "--focus=false", "--shell=none",
        "-c", request.cwd, ...overrides, "--json", "--", ...request.argv);
    } catch { return unavailable("launch outcome unknown; inspect Rex before retrying"); }
    const address = result?.block_ids?.[0];
    if (!id(address, "block:") || address === block || result.block_ids.length !== 1 || !id(result.window_id, "window:")) {
      return unavailable("ambiguous launch response; inspect Rex before retrying");
    }
    const snapshot: TerminalSnapshot = {
      address, name: request.name, parent: block, cwd: request.cwd, notify: false, state: "live",
      status: null, turn: 0, exitCode: null, signal: null, createdMs: Date.now(), finishedMs: null,
      labels: { ...request.labels, rexInstance: instance, rexSession: session, rexWindow: result.window_id, rexBlock: address },
    };
    this.#owned.set(address, { snapshot, dir });
    if (signal?.aborted) { await this.kill(address); signal.throwIfAborted(); }
    return snapshot;
  }
  restore(record: { terminal: string; labels: Record<string, string>; runDir?: string; runId: string; cwd: string; terminalName: string }) {
    const { labels, terminal, runDir } = record;
    if (!runDir || labels.rexInstance !== this.context.instance || labels.rexBlock !== terminal ||
        labels["interactive-subagents-parent"] !== this.parentId || labels["interactive-subagents-run"] !== record.runId ||
        !id(terminal, "block:") || terminal === this.context.block || !id(labels.rexSession, "session:") || !id(labels.rexWindow, "window:")) return;
    this.#owned.set(terminal, { dir: runDir, snapshot: {
      address: terminal, labels, cwd: record.cwd, name: record.terminalName, parent: this.context.block,
      notify: false, state: "live", status: null, turn: 0, exitCode: null, signal: null, createdMs: 0, finishedMs: null,
    } });
  }
  async tryGet(address: string): Promise<TerminalSnapshot | null> {
    const owned = this.#owned.get(address);
    if (!owned) return unavailable("unverified child identity");
    await this.current();
    const { snapshot, dir } = owned;
    const listing = await json(this.run, "block", "ls", "-s", snapshot.labels.rexSession!, "--json");
    if (!Array.isArray(listing?.blocks) || !listing.blocks.every((b: { block_id: string }) => id(b?.block_id, "block:"))) {
      return unavailable("invalid block list");
    }
    const found = listing.blocks.find((b: { block_id: string }) => b.block_id === address);
    if (!found) return null;
    if (found.window_id !== snapshot.labels.rexWindow) return unavailable("child moved to another window");
    try {
      const state = JSON.parse(await readFile(path.join(dir, "rex-state.json"), "utf8"));
      if (state.block !== address || !Number.isSafeInteger(state.turn) || state.turn < 0 ||
          !["idle", "working", "blocked"].includes(state.status?.state)) return unavailable("invalid child state");
      return { ...snapshot, status: state.status, turn: state.turn, labels: { ...snapshot.labels,
        ...(typeof state.session === "string" ? { "interactive-subagent-session": state.session } : {}) } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return snapshot;
      return unavailable("cannot read child observations");
    }
  }
  async get(address: string) {
    const terminal = await this.tryGet(address);
    if (!terminal) throw new InteractiveSubagentError("not_found", "Rex child exited");
    return terminal;
  }
  async list(options: Parameters<TerminalBackend["list"]>[0]) {
    const terminals: TerminalSnapshot[] = [];
    for (const [key, { snapshot }] of this.#owned) {
      if (!Object.entries(options.labels).every(([k, v]) => snapshot.labels[k] === v)) continue;
      const live = await this.tryGet(key);
      if (live) terminals.push(live); // Rex automatically removes exited blocks.
    }
    return { terminals };
  }
  async read(address: string, lines = 60) {
    const { labels } = await this.get(address);
    const raw = await this.run(["capture", "-s", labels.rexSession!, "-b", address, "--trim"]);
    return { text: raw.trimEnd().split("\n").slice(-Math.max(1, lines)).join("\n"), how: "rex capture", complete: false };
  }
  async label(address: string, labels: Record<string, string | null>) {
    const owned = this.#owned.get(address);
    if (!owned) return unavailable("unverified child identity");
    const key = "interactive-subagent-session";
    if (labels[key]) owned.snapshot.labels[key] = labels[key];
    else if (labels[key] === null) delete owned.snapshot.labels[key];
  }
  async interrupt(address: string) {
    const { labels, status } = await this.get(address);
    if (status?.state === "blocked") throw new InteractiveSubagentError("blocked", "Answer in Rex first");
    await this.run(["send-key", "-s", labels.rexSession!, "-b", address, "ctrl+c"]);
    return { outcome: "sent", key: "ctrl+c" };
  }
  async kill(address: string, options?: { settledTurn: number }) {
    const live = await this.tryGet(address);
    if (live && options && (live.status?.state !== "idle" || live.turn !== options.settledTurn)) {
      return unavailable("child is no longer idle on the settled turn");
    }
    if (live) await this.run(["block", "close", "-s", live.labels.rexSession!, address]);
  }
  async remove(address: string) {
    if (await this.tryGet(address)) return unavailable("cannot remove a live child");
    this.#owned.delete(address);
  }
}
