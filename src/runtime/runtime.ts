/**
 * Once-per-session runtime state.
 *
 * `index.ts` creates this during `session_start`, after prerequisites. Later
 * phases attach the registry, scheduler, and lifecycle helpers.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ThinkingLevel } from "../agents/agents.ts";
import { PaseoBackend, paseoCommand, probePaseo, PASEO_VERSION } from "../backend/paseo.ts";
import { RexBackend, probeRex, rexCommand } from "../backend/rex.ts";
import { resolvePiInvocation } from "../child/pi-invocation.ts";
import { prepareHerdrCore } from "../backend/herdr-core.ts";
import type { PrerequisitesResult } from "../backend/herdr-prerequisites.ts";
import type { TerminalBackend } from "../backend/terminal-backend.ts";
import { type InteractiveSubagentsConfig, type ConfigWarning } from "../config/schema.ts";
import { type LoadedConfig, loadConfig, resolveAgentDir } from "../config/config.ts";

export type RuntimeMode = "ready" | "setup" | "child";

export interface AgentDirectories {
  user: string;
  project: string | null;
  package: string;
}

export interface ExtensionRuntime {
  available: boolean;
  mode: RuntimeMode;
  prerequisites: PrerequisitesResult;
  backend: TerminalBackend;
  terminalEndpoint: string | null;
  config: InteractiveSubagentsConfig;
  configWarnings: ConfigWarning[];
  loadedConfig: LoadedConfig;
  agentDirs: AgentDirectories;
  /** Base pi agent directory (contains agents/). */
  agentDir: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  trusted: boolean;
  parentSessionId: string;
  parentTerminalId: string | null;
  /** Parent model (`provider/id`) used as the child default. Refreshable. */
  parentModel: string | null;
  /** Parent thinking level used as the child default. Refreshable. */
  parentThinking: ThinkingLevel | null;
  createdAt: string;
}

export interface CreateRuntimeOptions {
  cwd: string;
  trusted: boolean;
  parentSessionId: string;
  env?: NodeJS.ProcessEnv;
  agentDir?: string;
  /** Current parent model and thinking level, used as child defaults. */
  parentModel?: string | null;
  parentThinking?: ThinkingLevel | null;
}

const PACKAGE_AGENTS_DIR = fileURLToPath(new URL("../../agents", import.meta.url));

function findNearestProjectAgentsDir(cwd: string): string | null {
  let current = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(current, ".pi", "agents");
    if (path.dirname(current) === current) return null;
    // Existence is checked lazily by discovery; returning the nearest candidate
    // keeps diagnostics stable even before an agents directory exists.
    if (nearestExists(candidate)) return candidate;
    current = path.dirname(current);
  }
}

function nearestExists(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Reference pi accepts for `--model`: `provider/id`. Kept structural so the
 * runtime does not depend on the pi-ai model type.
 */
export function modelRef(model: { provider?: unknown; id?: unknown } | null | undefined): string | null {
  if (!model) return null;
  const id = typeof model.id === "string" ? model.id.trim() : "";
  if (id.length === 0) return null;
  const provider = typeof model.provider === "string" ? model.provider.trim() : "";
  return provider.length > 0 ? `${provider}/${id}` : id;
}

async function preparePaseo(env: NodeJS.ProcessEnv, parentSessionId: string, cli: ReturnType<typeof paseoCommand>) {
  const pi = resolvePiInvocation({ env });
  try {
    const context = await probePaseo(cli, env, true);
    const prerequisites: PrerequisitesResult = {
      available: pi.ok, reason: pi.ok ? "ok" : "missing_pi", message: pi.ok ? "Paseo ready" : "Cannot resolve pi",
      pi, parentSessionId, parentTerminalId: context.agent, coreVersion: context.version, minimumVersion: PASEO_VERSION, missingEnv: [],
    };
    return { backend: new PaseoBackend(cli, context, parentSessionId, env), prerequisites };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Paseo validation failed";
    const prerequisites: PrerequisitesResult = { available: false, reason: "paseo_unavailable", message,
      pi, parentSessionId, parentTerminalId: null, coreVersion: null, minimumVersion: PASEO_VERSION, missingEnv: [] };
    return { backend: new PaseoBackend(cli, { agent: "", workspace: "", server: "" }, parentSessionId, env), prerequisites };
  }
}

async function prepareRex(env: NodeJS.ProcessEnv, parentSessionId: string, run: ReturnType<typeof rexCommand>) {
  const pi = resolvePiInvocation({ env });
  try {
    const context = await probeRex(run, env.REX_BLOCK);
    const prerequisites: PrerequisitesResult = {
      available: pi.ok, reason: pi.ok ? "ok" : "missing_pi", message: pi.ok ? "Rex ready" : "Cannot resolve pi",
      pi, parentSessionId, parentTerminalId: context.block, coreVersion: "1.0.1", minimumVersion: "1.0.1", missingEnv: [],
    };
    return { backend: new RexBackend(run, context, parentSessionId), prerequisites };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Rex validation failed";
    const prerequisites: PrerequisitesResult = { available: false, reason: "rex_unavailable", message,
      pi, parentSessionId, parentTerminalId: null, coreVersion: null, minimumVersion: "1.0.1", missingEnv: [] };
    return { backend: new RexBackend(run, { block: "", session: "", instance: "" }, parentSessionId), prerequisites };
  }
}

export async function selectBackend(
  config: InteractiveSubagentsConfig, env: NodeJS.ProcessEnv, parentSessionId: string, warnings: ConfigWarning[],
  run = rexCommand(env), paseo = paseoCommand(env),
) {
  const child = (env.PI_INTERACTIVE_SUBAGENT ?? env.PI_HC_SUBAGENT) === "1";
  if (!child && config.backend === "rex") return prepareRex(env, parentSessionId, run);
  if (!child && config.backend === "paseo") return preparePaseo(env, parentSessionId, paseo);

  // Select once at startup. Never redirect an in-flight launch to another backend.
  const hc = await prepareHerdrCore({ env, ...config.herdrCore, parentSessionId });
  if (config.backend !== "auto" || child || hc.prerequisites.available || hc.prerequisites.reason === "missing_pi") return hc;
  if (env.REX_BLOCK) {
    const rex = await prepareRex(env, parentSessionId, run);
    if (rex.prerequisites.available) {
      warnings.push({ source: "env", field: "backend", message: `hc: ${hc.prerequisites.reason}; using Rex` });
      return rex;
    }
    warnings.push({ source: "env", field: "backend", message: rex.prerequisites.message });
  }
  if (env.PASEO_AGENT_ID) {
    const selected = await preparePaseo(env, parentSessionId, paseo);
    if (selected.prerequisites.available) {
      warnings.push({ source: "env", field: "backend", message: `hc: ${hc.prerequisites.reason}; using Paseo Terminal` });
    }
    return selected;
  }
  return hc;
}

export async function createRuntime(options: CreateRuntimeOptions): Promise<ExtensionRuntime> {
  const env = options.env ?? process.env;
  const agentDir = options.agentDir ?? resolveAgentDir(env);
  const loaded = await loadConfig({
    cwd: options.cwd,
    trusted: options.trusted,
    env,
    agentDir,
  });
  const { backend, prerequisites } = await selectBackend(loaded.config, env, options.parentSessionId, loaded.warnings);
  if ((backend instanceof RexBackend || backend instanceof PaseoBackend) && !loaded.cleanupExplicit) loaded.config.cleanup = "remove";
  const mode: RuntimeMode =
    prerequisites.reason === "child_mode" ? "child" : prerequisites.available ? "ready" : "setup";

  return {
    available: prerequisites.available,
    mode,
    prerequisites,
    backend,
    terminalEndpoint: backend.socketPath,
    config: loaded.config,
    configWarnings: loaded.warnings,
    loadedConfig: loaded,
    agentDir,
    env,
    agentDirs: {
      user: path.join(agentDir, "agents"),
      project: findNearestProjectAgentsDir(options.cwd),
      package: PACKAGE_AGENTS_DIR,
    },
    cwd: options.cwd,
    trusted: options.trusted,
    parentSessionId: options.parentSessionId,
    parentTerminalId: prerequisites.parentTerminalId,
    parentModel: options.parentModel?.trim() || null,
    parentThinking: options.parentThinking ?? null,
    createdAt: new Date().toISOString(),
  };
}

/** Effective config + where agents are discovered from. */
export function runtimeDiagnostics(runtime: ExtensionRuntime): string {
  const dirs = [
    `agents.user: ${runtime.agentDirs.user}`,
    `agents.project: ${runtime.agentDirs.project ?? "(none)"}`,
    `agents.package: ${runtime.agentDirs.package}`,
    `backend: ${runtime.backend.id ?? "herdr-core"}`,
    ...runtime.configWarnings.filter(w => w.field === "backend").map(w => w.message),
    `${runtime.backend.id ?? "herdrCore"}.version: ${runtime.prerequisites.coreVersion ?? "unknown"}`,
    ...(runtime.backend.id === "rex" || runtime.backend.id === "paseo" ? [] : [`herdrCore.socket: ${runtime.terminalEndpoint ?? "(none)"}`]),
    `${runtime.backend.id ?? "herdrCore"}.parent: ${runtime.parentTerminalId ?? "(none: parentless children)"}`,
    `mode: ${runtime.mode}`,
  ];
  return dirs.join("\n");
}
