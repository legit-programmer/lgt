import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Agent, AgentStatus, ChannelSummary } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Sidebar } from "./Sidebar";

const quitWorkspace = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../api/client", async (original) => ({
  ...(await original<typeof import("../../api/client")>()), isTauri: () => true, quitWorkspace,
}));

const initial = useWorkspace.getState();
const ui = useUi.getState();
afterEach(() => {
  cleanup();
  useWorkspace.setState(initial, true);
  useUi.setState(ui, true);
});

it("surfaces unread counts, agent status and selection after navigating to a folded group", () => {
  const room = { kind: "channel", name: "design", channel_id: "design", active_runs: [], unread_count: 3,
    created_at: "2026-12-19", last_activity_at: "2026-12-19" } as unknown as ChannelSummary;
  useWorkspace.setState({
    agents: { scout: { agent_id: "scout", handle: "scout", name: "Scout", description: "Testing", dm_channel_id: "dm" } as Agent },
    statuses: { scout: { agent_id: "scout", state: "working" } as AgentStatus },
    channels: { design: room, dm: { ...room, channel_id: "dm", kind: "dm", unread_count: 0 } },
  });
  useUi.setState({ view: { kind: "channel", channelId: "dm" } });
  render(<Sidebar />);
  expect(screen.getByRole("button", { name: /scout, working/ }).getAttribute("aria-current")).toBe("page");
  const toggle = screen.getByRole("button", { name: /Channels/ });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("design")).toBeNull();
  act(() => useUi.getState().openChannel("design"));
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /design, 3 unread/ }).getAttribute("aria-current")).toBe("page");
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /design, 3 unread/ }).getAttribute("aria-current")).toBe("page");
  act(() => useUi.getState().openChannel("dm"));
  expect(screen.queryByRole("button", { name: /design, 3 unread/ })).toBeNull();
  const dms = screen.getByRole("button", { name: /Direct messages/ });
  fireEvent.click(dms);
  expect(dms.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /scout, working/ }).getAttribute("aria-current")).toBe("page");
});

it("says when an agent is done or needs the person", () => {
  const dm = { kind: "dm", channel_id: "dm", active_runs: [], unread_count: 1,
    created_at: "2026-12-19", last_activity_at: "2026-12-19" } as unknown as ChannelSummary;
  const show = (state: AgentStatus["state"]) => useWorkspace.setState({
    agents: { scout: { agent_id: "scout", handle: "scout", name: "Scout", description: "Testing", dm_channel_id: "dm" } as Agent },
    statuses: { scout: { agent_id: "scout", state } as AgentStatus }, channels: { dm },
  });
  show("needs_you");
  render(<Sidebar />);
  expect(screen.getByRole("button", { name: "scout, needs you, 1 unread" })).toBeTruthy();
  expect(screen.getByText("needs you")).toBeTruthy();
  act(() => show("done"));
  expect(screen.getByText("done")).toBeTruthy();
});

it("keeps a channel row on one line whether it is open, working or quiet", () => {
  const room = { kind: "channel", name: "design", channel_id: "design", unread_count: 0, created_at: "2026-12-19", last_activity_at: "2026-12-19",
    active_runs: [], preview: { author_id: "local", text_excerpt: "Try **green**" } } as unknown as ChannelSummary;
  const scout = { agent_id: "scout", handle: "scout", name: "Scout", description: "", dm_channel_id: "dm" } as Agent;
  useWorkspace.setState({ agents: { scout }, channels: { design: room } });
  useUi.setState({ view: { kind: "channel", channelId: "design" } });
  render(<Sidebar />);
  const row = screen.getByRole("button", { name: "#design" });
  expect(row.textContent).not.toContain("green");
  expect(row.title).toContain("you: Try green");
  act(() => useWorkspace.setState({ channels: { design: { ...room,
    active_runs: [{ run_id: "r1", agent_id: "scout", status: "running" }] } as unknown as ChannelSummary } }));
  expect(screen.getByRole("button", { name: "#design, 1 working · scout" }).textContent).toContain("working");
});

it("asks before quitting only while agents are working", async () => {
  const status = { agent_id: "scout", state: "working", active_runs: [{ run_id: "r", channel_id: "design", started_at: null }] } as unknown as AgentStatus;
  useWorkspace.setState({ agents: { scout: { agent_id: "scout", handle: "scout", name: "Scout", description: "" } as Agent },
    statuses: { scout: status }, channels: {} });
  render(<Sidebar />);
  fireEvent.click(screen.getByRole("button", { name: "Quit Lgt" }));
  expect(screen.getByRole("dialog", { name: "Quit while scout is working?" })).toBeTruthy();
  expect(quitWorkspace).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  act(() => useWorkspace.setState({ statuses: { scout: { ...status, state: "idle", active_runs: [] } } }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Quit Lgt" })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(quitWorkspace).toHaveBeenCalledOnce();
});
