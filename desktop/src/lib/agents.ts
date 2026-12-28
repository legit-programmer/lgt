import type { CSSProperties } from "react";
import type { Agent, AgentStatus, Harness } from "../api/types";

/** Server hue indexes 0-7, in creation order. */
const HUES = ["violet", "sky", "pink", "green", "lime", "plum", "indigo", "sand"] as const;

export function hueName(hue: number | null | undefined): (typeof HUES)[number] {
  return HUES[((hue ?? 0) % HUES.length + HUES.length) % HUES.length];
}

export function hueVar(hue: number | null | undefined): string {
  return `var(--agent-${hueName(hue)})`;
}

export function hueStyle(agent: Pick<Agent, "hue"> | null | undefined): CSSProperties {
  return { "--h": hueVar(agent?.hue) } as CSSProperties;
}

const HARNESS_TITLE: Record<string, string> = {
  claude: "Claude", claude_code: "Claude", codex: "Codex", gemini: "Gemini", custom: "Custom",
};

export function harnessTitle(harness: string): string {
  return HARNESS_TITLE[harness] ?? harness;
}

/** A model without its catalog label: "sonnet" reads "Sonnet", and an exact id such as gpt-6.2-sol stays as it is. */
export function modelTitle(model: string): string {
  return /^[a-z]+$/.test(model) ? model.charAt(0).toUpperCase() + model.slice(1) : model;
}

/** "Claude · Sonnet": the catalog's model label as written, or the model id. */
export function cliTitle(agent: Pick<Agent, "harness" | "model">, harnesses?: Harness[]): string {
  const catalog = harnesses?.find((h) => h.harness === agent.harness);
  const model = catalog?.models.find((m) => m.id === agent.model);
  return `${harnessTitle(agent.harness)} · ${model?.label ?? modelTitle(agent.model)}`;
}

/** How a CLI stands on this computer, in the same words on every screen. */
export function cliState(harness: Pick<Harness, "found" | "error" | "auth">): { text: string; tone: string } {
  if (!harness.found) return { text: "Not installed", tone: "fv-chip--failed" };
  if (harness.error) return { text: "Needs a check", tone: "fv-chip--failed" };
  if (harness.auth === "signed_out") return { text: "Sign in", tone: "fv-chip--failed" };
  return { text: "Ready", tone: "fv-chip--success" };
}

/** Everything signs with its alias, which is only how you call it; an author is shown under the name on the sidebar. */
export function authorName(handle: string, everythingAlias: string | undefined): string {
  return handle === everythingAlias || handle === "everything" ? "Everything" : handle;
}

export function activeAgents(agents: Record<string, Agent>): Agent[] {
  return Object.values(agents)
    .filter((agent) => !agent.retired_at)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function isWorking(status: AgentStatus | undefined): boolean {
  return status?.state === "working";
}

export function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}
