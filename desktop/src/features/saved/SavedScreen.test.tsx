import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run, SavedMessage, WorkspaceEvent } from "../../api/types";
import { api } from "../../api/client";
import { useWorkspace } from "../../store/workspace";
import { useUi, viewFromHash, viewToHash } from "../../store/ui";
import { SavedScreen } from "./SavedScreen";
import { SaveMessageButton } from "./SaveMessageButton";
import { Timeline } from "../channel/Timeline";
import { ThreadPanel } from "../channel/ThreadPanel";
import type { BlockContext } from "../channel/blocks";

const base = useWorkspace.getState();
const ui = useUi.getState();
const item: SavedMessage = {
  channel_id: "room", seq: 7, channel_kind: "channel", channel_name: "workshop", archived_at: null,
  author_kind: "human", author_id: "local", author_name: "Owner", saved_at: "2026-12-14T00:00:00Z",
  text_excerpt: "Original excerpt",
};
const ctx: BlockContext = {
  channelId: "room", isDm: false, cwd: "", agents: {}, memberIds: new Set(), handles: new Set(),
  displayName: "Owner", runs: {}, onReply: vi.fn(),
};

function message(seq: number, text: string, author_kind: "human" | "agent" = "human"): WorkspaceEvent {
  return {
    id: seq, seq, channel_id: "room", kind: "message", ts: "2026-12-14T00:00:00Z",
    author_kind, author_id: author_kind === "human" ? "local" : "agent", run_id: author_kind === "human" ? null : "run",
    chain_id: 1, hop: 0, payload: { text, mentions: [] },
  };
}

beforeEach(() => {
  useWorkspace.setState({ ...base, connection: "open", savedMessages: [] });
  useUi.setState({ ...ui, view: { kind: "saved" } });
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Saved messages", () => {
  it("uses server frames for button state, edits, empty state and reconnects", async () => {
    const save = vi.spyOn(api, "saveMessage").mockResolvedValue(undefined);
    const unsave = vi.spyOn(api, "unsaveMessage").mockResolvedValue(undefined);
    render(<><SaveMessageButton channelId="room" seq={7} /><SavedScreen /></>);
    fireEvent.click(screen.getByRole("button", { name: "Save message #7" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("room", 7));
    expect(screen.getByText(/No saved messages yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save message #7" }).getAttribute("aria-pressed")).toBe("false");
    act(() => useWorkspace.getState().applyFrame({ type: "saved_messages", items: [item] }));
    expect(screen.getByText("Original excerpt")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unsave message #7" }).getAttribute("aria-pressed")).toBe("true");
    act(() => useWorkspace.getState().applyFrame({ type: "saved_messages", items: [{ ...item, text_excerpt: "Updated excerpt" }] }));
    expect(screen.queryByText("Original excerpt")).toBeNull();
    expect(screen.getByText("Updated excerpt")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unsave message #7 in #workshop" }));
    await waitFor(() => expect(unsave).toHaveBeenCalledWith("room", 7));
    expect(screen.getByText("Updated excerpt")).toBeTruthy(); // no optimistic removal
    act(() => useWorkspace.getState().applyFrame({ type: "saved_messages", items: [] }));
    expect(screen.queryByText("Updated excerpt")).toBeNull();
    act(() => useWorkspace.getState().applyFrame({ type: "saved_messages", items: [item] }));
    act(() => useWorkspace.getState().setConnection("reconnecting"));
    expect(screen.queryByText("Original excerpt")).toBeNull();
    expect(screen.queryByRole("button", { name: "Unsave message #7" })).toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/Waiting/);
    act(() => useWorkspace.getState().applyFrame({ type: "saved_messages", items: [] }));
    expect(screen.getByText(/No saved messages yet/)).toBeTruthy();
  });

  it("opens the exact channel and seq, including archived conversations", () => {
    useWorkspace.setState({ savedMessages: [{ ...item, archived_at: "2026-12-14" }] });
    render(<SavedScreen />);
    expect(screen.getByText("Owner")).toBeTruthy();
    expect(screen.getByText("#workshop · archived · #7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Jump to message #7 in #workshop" }));
    expect(useUi.getState().view).toEqual({ kind: "channel", channelId: "room", anchorSeq: 7 });
    expect(viewFromHash(viewToHash({ kind: "saved" }))).toEqual({ kind: "saved" });
  });

  it("scrolls to the specific original message, not a run segment heading", () => {
    const first = message(6, "First message", "agent");
    const second = message(7, "Target message", "agent");
    useWorkspace.setState({ timelines: { room: { events: { 6: first, 7: second }, oldestSeq: 6, loading: false, hasOlder: false } } });
    render(<Timeline channelId="room" ctx={ctx} anchorSeq={7} empty={null} />);
    const target = screen.getByText("Target message").closest("[data-message-seq]");
    expect(target?.classList.contains("is-anchor")).toBe(true);
    expect(target?.getAttribute("data-message-seq")).toBe("7");
  });

  it("pages to a very old anchor without an arbitrary history limit", async () => {
    const total = 5101;
    const pages = vi.spyOn(api, "events").mockImplementation(async (_channelId, params) => {
      const end = (params.before_seq ?? total + 1) - 1;
      const start = Math.max(1, end - (params.limit ?? 100) + 1);
      return Array.from({ length: end - start + 1 }, (_, i) => message(start + i, "History"));
    });
    await useWorkspace.getState().loadAround("room", 1);
    expect(useWorkspace.getState().timelines.room.events[1]?.seq).toBe(1);
    expect(pages.mock.calls.length).toBeGreaterThan(50);
  });

  it("opens the run's thread and highlights a saved progress message", async () => {
    const prompt = message(6, "Start here");
    vi.spyOn(api, "run").mockResolvedValue({ trigger_seq: 6 } as Run);
    const progress = message(7, "Progress message", "agent");
    const final = message(8, "Final reply", "agent");
    const end = { ...message(9, "", "agent"), kind: "run_status", payload: { agent_id: "agent", status: "completed", final_seq: 8 } };
    useWorkspace.setState({ timelines: { room: { events: { 6: prompt, 7: progress, 8: final, 9: end }, oldestSeq: 6, loading: false, hasOlder: false } } });
    render(<Timeline channelId="room" ctx={ctx} anchorSeq={7} empty={null} />);
    expect(useUi.getState().threadRunId).toBe("run");
    expect(screen.queryByText("Progress message")).toBeNull();
    const { container } = render(<QueryClientProvider client={new QueryClient()}>
      <ThreadPanel runId="run" ctx={ctx} anchorSeq={7} />
    </QueryClientProvider>);
    await waitFor(() => expect(container.querySelector(".thread-origin")?.textContent).toContain("Start here"));
    expect(screen.getByText("Progress message").closest("[data-message-seq]")?.classList.contains("is-anchor")).toBe(true);
    expect(screen.getByRole("button", { name: "Save message #7" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reply to message #7" })).toBeNull();
  });
});
