import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import type { WorkspaceEvent } from "../../api/types";
import { useWorkspace } from "../../store/workspace";
import { Timeline } from "./Timeline";

vi.mock("./blocks", () => ({
  Divider: () => null, HumanMessage: () => null, Notice: () => null,
  RoutingNotice: () => null, RunEnd: () => null, RunSegment: () => null,
}));

const base = useWorkspace.getState();
let top: number;
let hidden: boolean;
let focused: boolean;

function event(channelId: string, seq: number): WorkspaceEvent {
  return {
    id: seq, channel_id: channelId, seq, ts: "2026-12-14T12:00:00Z", kind: "message",
    author_kind: "agent", author_id: "a1", run_id: null, chain_id: seq, hop: 0,
    payload: { text: "Synthetic reply", mentions: [] },
  };
}

function view(channelId: string) {
  return <Timeline channelId={channelId} empty={null} ctx={{
    channelId, isDm: false, cwd: "/tmp", agents: {}, memberIds: new Set(),
    handles: new Set(), displayName: "Fixture", runs: {}, onReply: vi.fn(),
  }} />;
}

function receive(seq: number, channelId = "c1") {
  act(() => useWorkspace.getState().applyFrame({ type: "event", event: event(channelId, seq) }));
}

function scrollTo(next: number) {
  top = next;
  fireEvent.scroll(screen.getByRole("log"));
}

function setHidden(next: boolean) {
  hidden = next;
  fireEvent(document, new Event("visibilitychange"));
}

function advance(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  top = 900;
  hidden = false;
  focused = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(() => top);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(api, "markRead").mockResolvedValue({} as Awaited<ReturnType<typeof api.markRead>>);
  useWorkspace.setState({
    ...base, timelines: {
      c1: { events: { 10: event("c1", 10) }, oldestSeq: 10, hasOlder: false, loading: false },
      c2: { events: { 1: event("c2", 1) }, oldestSeq: 1, hasOlder: false, loading: false },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("acknowledges the latest reply on returning to bottom without another event", () => {
  render(view("c1"));
  advance(400);
  expect(api.markRead).toHaveBeenCalledWith("c1", 10);
  scrollTo(300);
  expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  receive(11);
  receive(12);
  advance(800);
  expect(api.markRead).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Jump to latest", description: "New activity" })).toBeTruthy();
  scrollTo(900);
  advance(399);
  expect(api.markRead).toHaveBeenCalledTimes(1);
  advance(1);
  expect(api.markRead).toHaveBeenLastCalledWith("c1", 12);
  scrollTo(899);
  advance(400);
  expect(api.markRead).toHaveBeenCalledTimes(2);
});

it("cancels on scrolling away and requires a fresh debounce when coming back", () => {
  render(view("c1"));
  advance(250);
  scrollTo(300);
  advance(800);
  expect(api.markRead).not.toHaveBeenCalled();
  scrollTo(900);
  advance(399);
  expect(api.markRead).not.toHaveBeenCalled();
  advance(1);
  expect(api.markRead).toHaveBeenCalledExactlyOnceWith("c1", 10);
});

it("cancels on hiding, then acknowledges the latest hidden reply on becoming visible", () => {
  render(view("c1"));
  advance(250);
  setHidden(true);
  advance(800);
  expect(api.markRead).not.toHaveBeenCalled();
  receive(11);
  advance(800);
  expect(api.markRead).not.toHaveBeenCalled();
  setHidden(false);
  advance(399);
  expect(api.markRead).not.toHaveBeenCalled();
  advance(1);
  expect(api.markRead).toHaveBeenCalledExactlyOnceWith("c1", 11);
});

it("does not acknowledge during a smooth jump until the timeline reaches bottom", () => {
  render(view("c1"));
  advance(400);
  scrollTo(300);
  receive(11);
  const log = screen.getByRole("log");
  log.scrollTo = vi.fn();
  const jump = screen.getByRole("button", { name: "Jump to latest", description: "New activity" });
  jump.focus();
  fireEvent.click(jump);
  expect(document.activeElement).toBe(log);
  advance(500);
  expect(api.markRead).toHaveBeenCalledTimes(1);
  scrollTo(900);
  advance(400);
  expect(api.markRead).toHaveBeenLastCalledWith("c1", 11);
  expect(api.markRead).toHaveBeenCalledTimes(2);
});

it("rechecks geometry and visibility at the deadline, even before events arrive", () => {
  render(view("c1"));
  top = 300; // The browser has not dispatched scroll yet.
  advance(400);
  expect(api.markRead).not.toHaveBeenCalled();
  scrollTo(900);
  hidden = true; // The visibilitychange event has not been dispatched yet.
  advance(400);
  expect(api.markRead).not.toHaveBeenCalled();
  setHidden(false);
  advance(400);
  expect(api.markRead).toHaveBeenCalledExactlyOnceWith("c1", 10);
});

it("debounces newer visible sequences and cancels stale channel and unmount timers", () => {
  const { rerender, unmount } = render(view("c1"));
  advance(250);
  receive(11);
  advance(399);
  expect(api.markRead).not.toHaveBeenCalled();
  advance(1);
  expect(api.markRead).toHaveBeenCalledExactlyOnceWith("c1", 11);

  receive(12);
  advance(250);
  rerender(view("c2"));
  advance(399);
  expect(api.markRead).toHaveBeenCalledTimes(1);
  advance(1);
  expect(api.markRead).toHaveBeenLastCalledWith("c2", 1);
  receive(2, "c2");
  unmount();
  advance(800);
  expect(api.markRead).toHaveBeenCalledTimes(2);
});

it("keeps a reply unread while the window is behind others, so its agent still needs you", () => {
  focused = false;
  render(view("c1"));
  advance(800);
  expect(api.markRead).not.toHaveBeenCalled();
  focused = true;
  fireEvent.focus(window);
  advance(400);
  expect(api.markRead).toHaveBeenCalledExactlyOnceWith("c1", 10);
  focused = false;
  fireEvent.blur(window);
  receive(11);
  advance(800);
  expect(api.markRead).toHaveBeenCalledTimes(1);
});
