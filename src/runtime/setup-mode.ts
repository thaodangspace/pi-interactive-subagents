/**
 * User-facing setup mode: the extension is loaded, but tools are not.
 */
import { HC_MIN_VERSION } from "../core/hc-types.ts";
import type { PrerequisitesResult } from "../backend/herdr-prerequisites.ts";
import { COMMAND_NAME } from "../ui/command-name.ts";

export function setupMessage(prerequisites: PrerequisitesResult): string {
  if (prerequisites.reason === "rex_unavailable" || prerequisites.reason === "paseo_unavailable") return prerequisites.message;
  const lines: string[] = [];
  lines.push("A running herdr-core is preferred. Auto mode can also use Rex or Paseo Terminal.");
  lines.push("");
  lines.push("Start it with: hc run --bg --name pi pi");
  lines.push("Or open pi inside the Herdr app.");
  lines.push("");
  lines.push("Outside hc, point at a running core socket instead:");
  lines.push("  PI_INTERACTIVE_SUBAGENTS_SOCKET=/path/to/core.sock pi");
  lines.push("(or set herdrCore.socketPath in interactive-subagents.json)");
  lines.push("Children then start as root terminals unless herdrCore.parentTerminal /");
  lines.push("PI_INTERACTIVE_SUBAGENTS_PARENT_TERMINAL names a live terminal to parent them to.");
  lines.push("");
  switch (prerequisites.reason) {
    case "missing_env":
      lines.push(`Missing: ${prerequisites.missingEnv.join(", ")}`);
      break;
    case "core_unreachable":
      lines.push(prerequisites.message);
      lines.push("Check that the core is running: hc server status");
      break;
    case "core_too_old":
      lines.push(`Required: hc >= ${HC_MIN_VERSION}; found ${prerequisites.coreVersion ?? "unknown"}.`);
      lines.push("Update with: hc update");
      break;
    case "missing_pi":
      lines.push(prerequisites.message);
      lines.push("Ensure `pi` is on PATH or reinstall pi.");
      break;
    default:
      lines.push(prerequisites.message);
      break;
  }
  return lines.join("\n");
}

export function setupNotification(prerequisites: PrerequisitesResult): string {
  if (prerequisites.reason === "paseo_unavailable") {
    return `interactive-subagents: subagent tools disabled: ${prerequisites.message}. Run /${COMMAND_NAME} for details.`;
  }
  if (prerequisites.reason === "missing_env") {
    return `interactive-subagents: no reachable herdr-core socket or fallback backend; subagent tools are disabled. Run /${COMMAND_NAME} for setup.`;
  }
  return `interactive-subagents: subagent tools are disabled (${prerequisites.reason}). Run /${COMMAND_NAME} for details.`;
}
