import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { ChannelSummary, Run, WorkspaceEvent } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { CommandPalette } from "../palette/CommandPalette";
import { ChannelScreen } from "./ChannelScreen";

const base = useWorkspace.getState();
const ui = useUi.getState();
const channel = { channel_id: "room", kind: "channel", name: "workshop", cwd: "/fixture",
  primary_agent_id: "agent", routing_mode: "primary", members: [], active_runs: [] } as unknown as ChannelSummary;
const time = "2026-12-14T00:00:00Z";

function event(seq: number, kind: string, payload: Record<string, unknown>, agent = true): WorkspaceEvent {
  return { seq, id: seq, channel_id: "room", ts: time, kind, payload, chain_id: 1, hop: 0,
    author_kind: agent ? "agent" : "human", author_id: agent ? "agent" : "local", run_id: agent ? "run" : null };
}

function history(paged: boolean) {
  const status = (seq: number, status: string) => event(seq, "run_status", {
    status, agent_id: "agent", ...(status === "completed" ? { final_seq: 8 } : {}),
  });
  const events = [
    event(1, "message", { text: "Human needle", mentions: [] }, false),
    status(2, "queued"), status(3, "starting"), status(4, "running"),
    event(5, "message", { text: "Progress needle", mentions: [] }),
    event(6, "tool_call", { tool_call_id: "tool", tool: "read", summary: "Tool needle" }),
    event(7, "tool_result", { tool_call_id: "tool", is_error: false, output: "Benign output" }),
    event(8, "message", { text: "Final needle", mentions: [] }),
    status(9, "completed"),
  ];
  if (paged) for (let seq = 10; seq <= 211; seq++)
    events.push(event(seq, "message", { text: `Filler ${seq}`, mentions: [] }, false));
  return events;
}

function Navigation() {
  const view = useUi((s) => s.view);
  return <>{view.kind === "channel" ? <ChannelScreen key={view.channelId} channelId={view.channelId} anchorSeq={view.anchorSeq} /> : null}<CommandPalette /></>;
}

let scrolled: Element[];
beforeEach(() => {
  useWorkspace.setState({ ...base, channels: { room: channel }, connection: "open" });
  useUi.setState({ ...ui, view: { kind: "home" }, detailOpen: false, paletteOpen: false });
  scrolled = [];
  Element.prototype.scrollIntoView = vi.fn(function(this: Element) { scrolled.push(this); });
  Element.prototype.scrollTo = vi.fn();
  Element.prototype.hasPointerCapture = () => false;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  vi.spyOn(api, "run").mockResolvedValue({ trigger_seq: 1 } as Run);
  vi.spyOn(api, "markRead").mockResolvedValue(channel);
  vi.spyOn(api, "commands").mockResolvedValue([]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup(paged: boolean) {
  const events = history(paged);
  vi.spyOn(api, "events").mockImplementation(async (_channel, { before_seq, limit = 100 } = {}) =>
    events.filter((ev) => before_seq === undefined || ev.seq < before_seq).slice(-limit));
  vi.spyOn(api, "search").mockImplementation(async (term) => ({
    agents: [], channels: [],
    messages: events.flatMap((ev) => {
      const text = ev.payload.text ?? ev.payload.summary;
      return typeof text === "string" && text === term ? [{
        channel_id: ev.channel_id, seq: ev.seq, kind: ev.kind, author_id: ev.author_id, text,
      }] : [];
    }),
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={queryClient}><TooltipProvider><Navigation /></TooltipProvider></QueryClientProvider>);
}

async function jump(text: string) {
  act(() => useUi.getState().setPaletteOpen(true));
  const dialog = within(screen.getByRole("dialog", { name: "Search or jump to" }));
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: text } });
  const result = await dialog.findByRole("option", { name: new RegExp(text) }, { timeout: 4000 });
  fireEvent.click(result);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Search or jump to" })).toBeNull());
}

async function expectJump(container: HTMLElement, text: string, seq: number, thread: boolean) {
  await waitFor(() => {
    const target = Array.from(container.querySelectorAll(`${thread ? ".thread-panel" : ".timeline"} .is-anchor`))
      .find((el) => el.textContent?.includes(text));
    expect(target).toBeDefined();
    expect(target?.getAttribute("data-seq")).toBe(String(seq));
    expect(target?.hasAttribute(text === "Tool needle" ? "data-tool-seq" : "data-message-seq")).toBe(true);
    expect(scrolled).toContain(target);
  });
  expect(useUi.getState().threadRunId).toBe(thread ? "run" : null);
}

it.each([false, true])("jumps to folded progress and tool calls, then direct final and human messages (paged=%s)", async (paged) => {
  const { container } = setup(paged);
  await jump("Progress needle");
  await expectJump(container, "Progress needle", 5, true);
  if (paged) {
    expect(api.events).toHaveBeenCalledWith("room", { before_seq: 112, limit: 100 });
    expect(api.events).toHaveBeenCalledWith("room", { before_seq: 12, limit: 100 });
  }
  await jump("Tool needle");
  await expectJump(container, "Tool needle", 6, true);
  // Repeating the same result after closing the panel must open it again.
  fireEvent.click(screen.getByRole("button", { name: "Close thread" }));
  // Normal events in the meantime must not reopen it.
  act(() => useWorkspace.getState().applyFrame({
    type: "event", event: event(paged ? 212 : 10, "message", { text: "New message", mentions: [] }, false),
  }));
  expect(useUi.getState().threadRunId).toBeNull();
  await jump("Tool needle");
  await expectJump(container, "Tool needle", 6, true);
  await jump("Final needle");
  await expectJump(container, "Final needle", 8, false);
  await jump("Human needle");
  await expectJump(container, "Human needle", 1, false);
}, 15000);
