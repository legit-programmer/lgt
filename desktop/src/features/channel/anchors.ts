import type { WorkspaceEvent } from "../../api/types";

// Run headers can have the same sequence as their first message or tool.
// Look for the actual search hit, not a header standing in for the run.
export function anchorTarget(content: HTMLElement | null, event: WorkspaceEvent) {
  const attr = event.kind === "message" ? "data-message-seq"
    : event.kind === "tool_call" ? "data-tool-seq" : "data-seq";
  return content?.querySelector(`[${attr}="${event.seq}"]`) ?? null;
}

const timers = new WeakMap<Element, number>();

export function revealAnchor(target: Element) {
  target.scrollIntoView({ block: "center" });
  target.classList.add("is-anchor");
  window.clearTimeout(timers.get(target));
  timers.set(target, window.setTimeout(() => {
    target.classList.remove("is-anchor");
    timers.delete(target);
  }, 2000));
}
