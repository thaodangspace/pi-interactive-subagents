import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CHILD_ENV } from "../child/child-command.ts";
import { InteractiveSubagentError } from "../core/error.ts";
import type { TerminalBackend, TerminalLaunch, TerminalSnapshot } from "./terminal-backend.ts";

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL("./paseo-launch.cjs", import.meta.url));
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const PASEO_VERSION = "0.21.3";
export type PaseoCommand = (args: string[]) => Promise<string>;
function fail(message: string): never {
  throw new InteractiveSubagentError("unavailable", `Paseo: ${message}`);
}
export function paseoCommand(env: NodeJS.ProcessEnv): PaseoCommand {
  return async args => {
    try {
      const cli = env.PASEO_CLI || "paseo";
      return (await exec(cli, ["--home", env.PASEO_HOME!, ...args], {
        env, timeout: 5000, maxBuffer: 2 * 1024 * 1024, encoding: "utf8",
      })).stdout;
    } catch { return fail("local CLI request failed"); }
  };
}
async function json(run: PaseoCommand, ...args: string[]) {
  try { return JSON.parse(await run([...args, "--json"])); }
  catch { return fail(`invalid or failed ${args[0]} request`); }
}
export async function probePaseo(run: PaseoCommand, env: NodeJS.ProcessEnv, startup = false) {
  const { PASEO_AGENT_ID: agent, PASEO_WORKSPACE_ID: workspace, PASEO_HOME: home } = env;
  if (!agent || !uuid.test(agent) || !workspace || !/^wks_[\w-]+$/.test(workspace) || !home || !path.isAbsolute(home)) {
    return fail("start Pi as a local Paseo workspace agent");
  }
  if (typeof process.execve !== "function" || process.platform === "win32" || !/^\/[\w./+-]+$/.test(process.execPath) ||
      !/^\/[\w./+@-]+$/.test(launcher) || !/^node(?:js)?$/.test(path.basename(process.execPath))) {
    return fail("requires Node with execve and shell-safe absolute installation paths");
  }
  const [status, agents, version] = await Promise.all([
    json(run, "status"), json(run, "ls", "--global", "--background"), run(["--version"]),
  ]);
  const cliVersion = version.trim();
  if (!/^0\.21\.(?:[3-9]|[1-9]\d+)$/.test(cliVersion) || status?.daemonVersion !== cliVersion) {
    return fail(`requires matching CLI and daemon 0.21.x >= ${PASEO_VERSION} (CLI ${cliVersion}, daemon ${status?.daemonVersion ?? "unknown"}); reload Pi after updating`);
  }
  if (status?.home !== home || status.localDaemon !== "running" || status.connectedDaemon !== "reachable" ||
      !/^srv_[\w-]+$/.test(status.serverId)) {
    return fail(`requires a reachable local daemon in the configured Paseo home`);
  }
  // Paseo publishes new agents only after Pi finishes session_start. Permit
  // discovery only; launch always repeats the strict probe before creation.
  const matches = Array.isArray(agents) ? agents.filter(a => a?.id === agent) : [];
  if (startup && Array.isArray(agents) && matches.length === 0) {
    return { agent, workspace, server: String(status.serverId), version: cliVersion, pending: true };
  }
  if (matches.length !== 1 || matches[0].workspaceId !== workspace || !/^pi(?:\/|$)/.test(matches[0].provider) || matches[0].archivedAt) {
    return fail("cannot verify parent Pi agent and workspace");
  }
  return { agent, workspace, server: String(status.serverId), version: cliVersion };
}
type Context = Omit<Awaited<ReturnType<typeof probePaseo>>, "version">;
type Owned = { snapshot: TerminalSnapshot; dir: string };
const addressOf = (id: string) => `paseo:${id}`;
async function waitFile(file: string, signal?: AbortSignal) {
  for (let i = 0; i < 200; i++) {
    signal?.throwIfAborted();
    try { return await readFile(file, "utf8"); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    await delay(25);
  }
  return fail("launcher handshake timed out");
}

export class PaseoBackend implements TerminalBackend {
  readonly id = "paseo";
  readonly socketPath = null;
  readonly run: PaseoCommand;
  readonly context: Context;
  readonly parentId: string;
  readonly env: NodeJS.ProcessEnv;
  readonly #owned = new Map<string, Owned>();
  constructor(run: PaseoCommand, context: Context, parentId: string, env: NodeJS.ProcessEnv) {
    this.run = run; this.context = context; this.parentId = parentId; this.env = env;
  }
  launchLabels() { return {}; }
  async launch(request: TerminalLaunch, signal?: AbortSignal) {
    const { agent, workspace, server } = this.context;
    const { env, labels, argv, name, cwd } = request;
    const dir = env[CHILD_ENV.runDir];
    if (!dir || env[CHILD_ENV.marker] !== "1" || !argv[0] || !path.isAbsolute(argv[0]) ||
        request.parent !== agent || labels["interactive-subagents-parent"] !== this.parentId ||
        !labels["interactive-subagents-run"]) return fail("invalid launch identity or executable");
    const current = await probePaseo(this.run, this.env);
    if (current.server !== server || current.agent !== agent || current.workspace !== workspace) return fail("parent changed; reload Pi");
    signal?.throwIfAborted();
    const created = await json(this.run, "terminal", "create", "--workspace", workspace, "--cwd", cwd, "--name", name)
      .catch(() => fail("creation outcome unknown; inspect workspace before retrying"));
    const id = created?.id;
    const address = addressOf(id);
    if (typeof id !== "string" || !uuid.test(id) || created.workspaceId !== workspace || created.name !== name ||
        created.cwd !== cwd || this.#owned.has(address)) return fail("unexpected terminal identity; inspect workspace");
    const snapshot: TerminalSnapshot = {
      address, name, parent: agent, cwd, notify: false, state: "live", status: null, turn: 0,
      exitCode: null, signal: null, createdMs: Date.now(), finishedMs: null,
      labels: { ...labels, paseoServer: server, paseoWorkspace: workspace, paseoAgent: agent, paseoTerminal: id },
    };
    this.#owned.set(address, { snapshot, dir });
    try {
      const tmp = await mkdtemp("/tmp/pi-paseo-");
      try {
        await this.get(address);
        signal?.throwIfAborted();
        const command = `exec ${process.execPath} ${launcher} ${tmp}`;
        const sent = await json(this.run, "terminal", "send-keys", id, "--literal", command);
        if (sent?.terminalId !== id || sent.keysSent !== command.length) return fail("incomplete launcher command");
        await this.send(id, "Enter");
        const ready = JSON.parse(await waitFile(path.join(tmp, "ready"), signal));
        if (ready.id !== id || ready.workspace !== workspace || ready.cwd !== await realpath(cwd)) return fail("wrong shell context");
        const child: Record<string, string> = { PI_INTERACTIVE_SUBAGENT_PASEO: address };
        for (const key of [...Object.values(CHILD_ENV), "PATH", "HOME", "PI_CODING_AGENT_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]) {
          if (env[key] !== undefined) child[key] = env[key];
        }
        const grant = { id, workspace, argv, env: child, expires: Date.now() + 5000 };
        await writeFile(path.join(tmp, "pending"), JSON.stringify(grant), { flag: "wx", mode: 0o600 });
        signal?.throwIfAborted();
        await rename(path.join(tmp, "pending"), path.join(tmp, "grant"));
        if (await waitFile(path.join(tmp, "accepted"), signal) !== id) return fail("launcher rejected");
        signal?.throwIfAborted();
        return snapshot;
      } finally { await rm(tmp, { recursive: true, force: true }); }
    } catch {
      try { await this.kill(address); }
      catch { return fail(`launch outcome unknown; inspect terminal ${id} before retrying`); }
      this.#owned.delete(address);
      signal?.throwIfAborted();
      return fail("terminal launcher failed; check shell startup and workspace");
    }
  }
  restore(record: Pick<Parameters<NonNullable<TerminalBackend["restore"]>>[0],
    "terminal" | "labels" | "runDir" | "runId" | "cwd" | "terminalName">) {
    const { terminal, labels, runDir, runId, cwd, terminalName } = record;
    const { agent, workspace, server } = this.context;
    if (this.context.pending || !labels || !runDir || labels.paseoServer !== server || labels.paseoWorkspace !== workspace || labels.paseoAgent !== agent ||
        !labels.paseoTerminal || !uuid.test(labels.paseoTerminal) || terminal !== addressOf(labels.paseoTerminal) ||
        labels["interactive-subagents-parent"] !== this.parentId || labels["interactive-subagents-run"] !== runId) return;
    this.#owned.set(terminal, { dir: runDir, snapshot: {
      address: terminal, labels, name: terminalName, cwd, parent: agent, notify: false, state: "live", status: null,
      turn: 0, exitCode: null, signal: null, createdMs: 0, finishedMs: null,
    } });
  }
  async tryGet(address: string): Promise<TerminalSnapshot | null> {
    const owned = this.#owned.get(address);
    if (!owned) return fail("unverified terminal");
    const { snapshot, dir } = owned;
    const { workspace, server } = this.context;
    const [status, rows] = await Promise.all([json(this.run, "status"), json(this.run, "terminal", "ls", "--workspace", workspace)]);
    if (status?.serverId !== server || status.localDaemon !== "running" || status.connectedDaemon !== "reachable" ||
        !Array.isArray(rows) || !rows.every(t => uuid.test(t?.id) && t.workspaceId === workspace)) return fail("unverified workspace listing");
    const matches = rows.filter(t => addressOf(t.id) === address);
    if (!matches.length) return null;
    if (matches.length !== 1 || matches[0].name !== snapshot.name || matches[0].cwd !== snapshot.cwd) return fail("terminal identity changed");
    try {
      const state = JSON.parse(await readFile(path.join(dir, "paseo-state.json"), "utf8"));
      if (state.block !== address || !Number.isSafeInteger(state.turn) || state.turn < 0 ||
          !["idle", "working", "blocked"].includes(state.status?.state)) return fail("invalid child state");
      return { ...snapshot, status: state.status, turn: state.turn, labels: { ...snapshot.labels,
        ...(typeof state.session === "string" ? { "interactive-subagent-session": state.session } : {}) } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return snapshot;
      return fail("cannot verify child observations");
    }
  }
  async get(address: string) {
    const item = await this.tryGet(address);
    if (!item) throw new InteractiveSubagentError("not_found", "Paseo terminal exited");
    return item;
  }
  async list(options: Parameters<TerminalBackend["list"]>[0]) {
    const terminals: TerminalSnapshot[] = [];
    for (const [address, { snapshot }] of this.#owned) {
      if (!Object.entries(options.labels).every(([k, v]) => snapshot.labels[k] === v)) continue;
      const live = await this.tryGet(address);
      if (live) terminals.push(live);
    }
    return { terminals };
  }
  async label(address: string, labels: Record<string, string | null>) {
    const owned = this.#owned.get(address);
    if (!owned) return fail("unverified terminal");
    const key = "interactive-subagent-session";
    if (labels[key]) owned.snapshot.labels[key] = labels[key];
    else if (labels[key] === null) delete owned.snapshot.labels[key];
  }
  async read(address: string, lines = 60) {
    const id = (await this.get(address)).labels.paseoTerminal!;
    const capture = await json(this.run, "terminal", "capture", id, "--scrollback");
    if (capture?.terminalId !== id || !Array.isArray(capture.lines) || !capture.lines.every((s: unknown) => typeof s === "string")) return fail("invalid capture");
    return { text: capture.lines.join("\n").trimEnd().split("\n").slice(-Math.max(1, lines)).join("\n"), how: "paseo capture", complete: false };
  }
  private async send(id: string, key: string) {
    const sent = await json(this.run, "terminal", "send-keys", id, key);
    if (sent?.terminalId !== id || sent.keysSent !== 1) return fail("key not confirmed");
  }
  async interrupt(address: string) {
    const live = await this.get(address);
    if (live.status?.state === "blocked") throw new InteractiveSubagentError("blocked", "Answer in Paseo first");
    await this.send(live.labels.paseoTerminal!, "C-c");
    return { outcome: "sent", key: "ctrl+c" };
  }
  async kill(address: string, options?: { settledTurn: number }) {
    const live = await this.tryGet(address);
    if (!live) return;
    if (options && (live.status?.state !== "idle" || live.turn !== options.settledTurn)) return fail("child is no longer idle on the settled turn");
    await json(this.run, "terminal", "kill", live.labels.paseoTerminal!);
    if (await this.tryGet(address)) return fail("terminal termination not confirmed");
  }
  async remove(address: string) {
    if (await this.tryGet(address)) return fail("cannot remove a live child");
    this.#owned.delete(address);
  }
}
