import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, AgentStatus, ChannelSummary } from "../api/types";
import { useUi } from "../store/ui";
import { useWorkspace } from "../store/workspace";
import { TrayHost } from "./TrayHost";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string, _args?: Record<string, unknown>) => undefined),
  listeners: {} as Record<string, (event: { payload: unknown }) => void>,
  quitWorkspace: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    mocks.listeners[name] = handler;
    return () => { delete mocks.listeners[name]; };
  },
}));
vi.mock("../api/client", async (original) => ({
  ...(await original<typeof import("../api/client")>()), isRemoteConnection: () => false, quitWorkspace: mocks.quitWorkspace,
}));

const workspace = useWorkspace.getState();
const ui = useUi.getState();
let focused: boolean;

const idle: AgentStatus = { agent_id: "scout", state: "idle", active_runs: [], activity: null, last_failure: null, question: null };
const working: AgentStatus = { ...idle, state: "working", active_runs: [{ run_id: "r9", channel_id: "design", started_at: null }] };
const asks = (run_id: string, channel_id = "design", text = "Drop **level 15**?"): AgentStatus =>
  ({ ...idle, state: "needs_you", question: { run_id, channel_id, seq: 7, text } });
const show = (status: AgentStatus) => act(() => useWorkspace.setState({ statuses: { scout: status } }));
const calls = (command: string) => mocks.invoke.mock.calls.filter(([name]) => name === command).map(([, args]) => args);

async function mount(status: AgentStatus) {
  useWorkspace.setState({
    ready: true, statuses: { scout: status },
    agents: { scout: { agent_id: "scout", handle: "scout" } as Agent },
    channels: {
      design: { channel_id: "design", kind: "channel", name: "design" } as ChannelSummary,
      dm: { channel_id: "dm", kind: "dm", name: null } as unknown as ChannelSummary,
      all: { channel_id: "all", kind: "channel", name: "everything", everything: true } as unknown as ChannelSummary,
    },
  });
  render(<TrayHost />);
  await waitFor(() => expect(mocks.listeners["tray-quit"]).toBeTruthy());
}

beforeEach(() => {
  focused = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
});
afterEach(() => {
  cleanup();
  useWorkspace.setState(workspace, true);
  useUi.setState(ui, true);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it("tells the tray who needs you and how many work", async () => {
  await mount(asks("r1"));
  await waitFor(() => expect(calls("update_tray")).toEqual([{ status: {
    waiting: [{ label: "scout needs you in #design", target: { channelId: "design", seq: 7 } }], working: 0,
  } }]));
  show(working);
  await waitFor(() => expect(calls("update_tray").at(-1)).toEqual({ status: { waiting: [], working: 1 } }));
});

it("notifies once for a question that arrives while the window isn't in front", async () => {
  await mount(asks("r1"));
  // It waited before the window opened, so it isn't news.
  show(idle);
  show(asks("r2"));
  await waitFor(() => expect(calls("notify")).toEqual([{ notification: {
    title: "scout needs you in #design", body: "Drop level 15?", target: { channelId: "design", seq: 7 },
  } }]));
  show({ ...asks("r2"), state: "working" });
  show(asks("r2"));
  show(asks("r3", "dm"));
  await waitFor(() => expect(calls("notify")).toHaveLength(2));
  expect(calls("notify")[1]).toMatchObject({ notification: { title: "scout needs you" } });
  show(asks("r4", "all"));
  await waitFor(() => expect(calls("notify")).toHaveLength(3));
  expect(calls("notify")[2]).toMatchObject({ notification: { title: "Everything needs you" } });
});

it("stays quiet while you are looking, or when notifications are off", async () => {
  await mount(idle);
  focused = true;
  show(asks("r1"));
  focused = false;
  useUi.setState({ notifyNeedsYou: false });
  show(asks("r2"));
  await waitFor(() => expect(calls("update_tray").length).toBeGreaterThan(1));
  expect(calls("notify")).toEqual([]);
});

it("opens the conversation behind a click", async () => {
  await mount(idle);
  act(() => mocks.listeners["tray-open"]({ payload: { channelId: "design", seq: 7 } }));
  expect(useUi.getState().view).toEqual({ kind: "channel", channelId: "design", anchorSeq: 7 });
});

it("quits from the tray at once, but shows the window and asks while agents work", async () => {
  await mount(working);
  await act(async () => mocks.listeners["tray-quit"]({ payload: null }));
  expect(screen.getByRole("dialog", { name: "Quit while scout is working?" })).toBeTruthy();
  expect(calls("show_window")).toHaveLength(1);
  expect(mocks.quitWorkspace).not.toHaveBeenCalled();
  await act(async () => screen.getByRole("button", { name: "Keep running in background" }).click());
  expect(calls("close_to_tray")).toHaveLength(1);
  // The page lives on in the tray, so the prompt is gone when the window returns.
  expect(screen.queryByRole("dialog")).toBeNull();
  show(idle);
  await act(async () => mocks.listeners["tray-quit"]({ payload: null }));
  expect(mocks.quitWorkspace).toHaveBeenCalledOnce();
});
