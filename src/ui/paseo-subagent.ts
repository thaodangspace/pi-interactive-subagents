import { lstatSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { selectedLocalBackend } from "../intertool/provider-id.ts";
import type { SubagentRecord } from "../runtime/types.ts";
import type { NotificationItem } from "../runtime/notifier.ts";
import type { SubagentResultDetails } from "../runtime/result-format.ts";

// Paseo 0.21.3's pi-subagents adapter reads these files from the daemon.
// Never hand it arbitrary session paths supplied by a terminal or tool result.
function transcript(record: SubagentRecord) {
  const file = record.sessionFile;
  if (!record.runDir || !file || !file.endsWith(".jsonl") || /[\r\n]/.test(file)) return {};
  try {
    const sessions = path.join(realpathSync(record.runDir), "sessions");
    if (path.dirname(realpathSync(file)) === sessions && lstatSync(file).isFile()) return { sessionFile: file };
  } catch { /* Session may not have been created yet. */ }
  return {};
}

function status(record: SubagentRecord) {
  switch (record.state) {
    case "completed": return "complete";
    case "failed": return "failed";
    case "cancelled": return "stopped";
    default: return "running";
  }
}

/** One native card per single spawn, not per subsequent control/send turn. */
export class PaseoCards {
  readonly #pending = new Map<string, string>();

  present(details: SubagentResultDetails, record?: SubagentRecord) {
    const agent = record?.agent || details.agent || "Subagent";
    const base = { ...details, mode: "single" };
    if (record && (record.provider === "paseo" || selectedLocalBackend({ id: "herdr-core" }, record)) &&
        record.runDir && !/[\r\n]/.test(record.runDir) &&
        status(record) === "running" && this.#publish(record, record.runDir)) {
      this.#pending.set(record.childId, record.runId);
      return { ...base, asyncId: record.runId, asyncDir: record.runDir, results: [] };
    }
    const success = (record?.state ?? details.state) === "completed";
    return { ...base, results: [{ agent, success, ...(record ? transcript(record) : {}) }] };
  }

  update(record: SubagentRecord) {
    if (!record.runDir || this.#pending.get(record.childId) !== record.runId) return;
    this.#publish(record, record.runDir);
    if (status(record) !== "running") this.#pending.delete(record.childId);
  }

  // The same notification wakes Pi and settles replay. Indent untrusted text
  // so child output cannot inject a second directory or transcript directive.
  notice(record: SubagentRecord, item: NotificationItem): NotificationItem {
    if (!record.runDir || this.#pending.get(record.childId) !== record.runId || status(record) === "running") return item;
    const outcome = record.state === "completed" ? "completed" : status(record);
    const file = transcript(record).sessionFile;
    const content = [`Background task ${outcome}: **${record.agent}**`,
      `Retention-managed async directory: ${record.runDir}`,
      ...(file ? [`Session file: ${file}`] : []),
      item.content.replace(/^/gm, "  ")].join("\n");
    return { ...item, customType: "subagent-notify", content };
  }

  #publish(record: SubagentRecord, dir: string) {
    const tmp = path.join(dir, `.status-${randomUUID()}`);
    try {
      const state = status(record);
      const steps = [{ agent: record.agent, status: state, ...transcript(record) }];
      writeFileSync(tmp, JSON.stringify({ state, steps }), { flag: "wx", mode: 0o600 });
      renameSync(tmp, path.join(dir, "status.json"));
      return true;
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* Presentation is best effort. */ }
      return false;
    }
  }
}
