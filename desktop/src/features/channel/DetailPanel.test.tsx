import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, Artefact, ChannelSummary, Run } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { DetailPanel } from "./DetailPanel";

const mocks = vi.hoisted(() => ({
  runs: vi.fn(), harnesses: vi.fn(), removeMember: vi.fn(),
  artefacts: vi.fn(), artefactContent: vi.fn(), renameArtefact: vi.fn(), deleteArtefact: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api: mocks }));
vi.mock("../../components/ProviderLogo", () => ({ ProviderLogo: () => <span /> }));
vi.mock("../../components/AgentInference", () => ({ AgentInference: ({ children }: { children: ReactNode }) => <>{children}</> }));

const agent = { agent_id: "a1", handle: "builder", harness: "codex", model: "m", reasoning_effort: null, retired_at: null } as Agent;
const channel = { channel_id: "c1", name: "work", kind: "channel", cwd: "/home/sam/work", cwd_managed: false, allow_handoff: true, primary_agent_id: "a1", active_runs: [] } as unknown as ChannelSummary;
const run = { run_id: "r1", agent_id: "a1", channel_id: "c1", status: "failed", started_at: new Date().toISOString(), tokens_total: 2400 } as Run;
const draft: Artefact = { path: "drafts/plan.md", name: "plan.md", kind: "markdown", size_bytes: 20, revision: "1", modified_at: "2026-12-19T10:00:00Z" };
const finalPlan = { ...draft, path: "final/plan.md" };
const finalSummary = { ...draft, path: "final/summary.md", name: "summary.md" };

beforeEach(() => {
  mocks.runs.mockResolvedValue([run]);
  mocks.harnesses.mockResolvedValue([]);
  mocks.removeMember.mockResolvedValue({});
  mocks.artefacts.mockResolvedValue([draft]);
  mocks.artefactContent.mockImplementation(async (_channelId: string, path: string) => new Response(`# ${path}`));
  mocks.renameArtefact.mockResolvedValue(undefined);
  mocks.deleteArtefact.mockResolvedValue(undefined);
  useUi.setState({ detailTab: "agents", detailOpen: true, selectedArtefact: null, view: { kind: "channel", channelId: channel.channel_id } });
  useWorkspace.setState({
    artefactRevision: 0,
    channels: { [channel.channel_id]: channel },
    statuses: { a1: { agent_id: "a1", state: "idle", active_runs: [], activity: null, last_failure: null } },
    contexts: { "c1:a1": { channel_id: "c1", agent_id: "a1", mode: "resume", start_seq: 1, messages_in_context: 12,
      context_tokens: 41_000, model_context_window: 200_000, checkpoint_seq: null } },
    usage: [{ agent: "a1", run_count: 3, tokens_in: 0, tokens_out: 0, tokens_cached_in: 0, tokens_cache_creation: 0,
      tokens_reasoning: 0, tokens_total: 9_000 }],
    runs: {},
    limits: {},
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const panel = (currentChannel: ChannelSummary) => (
    <QueryClientProvider client={client}><DetailPanel channel={currentChannel} members={[agent]} /></QueryClientProvider>
  );
  const { rerender } = render(panel(channel));
  return { client, showChannel: (currentChannel: ChannelSummary) => rerender(panel(currentChannel)) };
}

it("shows plan usage up front and keeps token figures behind the agent disclosure", async () => {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  useWorkspace.setState({ limits: { codex: {
    primary: { used_percent: 31, window_duration_mins: 300, resets_at: reset },
    secondary: { used_percent: 94, window_duration_mins: 10080, resets_at: reset },
  } } });
  mount();
  const last = await screen.findByRole("button", { name: "Details for builder" });
  expect(screen.getByRole("meter", { name: "5-hour plan usage" }).getAttribute("aria-valuenow")).toBe("31");
  expect(screen.getByRole("meter", { name: "Weekly plan usage" }).getAttribute("aria-valuenow")).toBe("94");
  expect(screen.getByText("31% used")).toBeTruthy();
  expect(screen.getByText("94% used · nearly full")).toBeTruthy();
  expect(screen.queryByRole("meter", { name: "Context window used" })).toBeNull();
  expect(screen.queryByText("9k tokens · 3 runs")).toBeNull();
  expect(last.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(last);
  expect(screen.getByRole("button", { name: "Details for builder" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("41k of 200k tokens · 12 messages")).toBeTruthy();
  expect(screen.getByText("9k tokens · 3 runs")).toBeTruthy();
});

it("shows the server's last run under the agent disclosure and opens it", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Details for builder" }));
  const last = await screen.findByRole("button", { name: /Failed · now · 2.4k tokens/ });
  expect(mocks.runs).toHaveBeenCalledWith({ channel_id: "c1", agent_id: "a1", limit: 1 });
  fireEvent.click(last);
  expect(useUi.getState()).toMatchObject({ detailTab: "run", runFilterAgentId: "a1", selectedRunId: "r1" });
});

it("shows no plan usage for a harness without reported limits", async () => {
  mount();
  await screen.findByRole("button", { name: "Details for builder" });
  expect(screen.queryByRole("group", { name: "Plan usage" })).toBeNull();
});

it("keeps removal behind a menu and a confirmation", async () => {
  mount();
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions for builder" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove from #work" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(mocks.removeMember).toHaveBeenCalledWith("c1", "a1"));
});

it("returns to the run filter after switching threads, or hides details if they started closed", () => {
  const ui = useUi.getState();
  ui.showRuns("a1", "r1");
  ui.openThread("r2");
  ui.openThread("r3");
  ui.closeThread();
  expect(useUi.getState()).toMatchObject({ detailOpen: true, detailTab: "run", selectedRunId: "r1", runFilterAgentId: "a1" });
  ui.setDetailOpen(false);
  ui.openThread("r3");
  ui.closeThread();
  expect(useUi.getState()).toMatchObject({ detailOpen: false, detailTab: "agents", threadRunId: null });
});

it("keeps Runs and Edit in the agent's actions menu", async () => {
  mount();
  expect(screen.queryByRole("button", { name: "Edit agent" })).toBeNull();
  const more = screen.getByRole("button", { name: "More actions for builder" });
  fireEvent.keyDown(more, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit agent" }));
  expect(useUi.getState().view).toMatchObject({ kind: "agent-edit", agentId: "a1" });
  fireEvent.keyDown(more, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Runs" }));
  expect(useUi.getState()).toMatchObject({ detailTab: "run", runFilterAgentId: "a1" });
});

async function confirmDraft(action: "Rename" | "Delete") {
  fireEvent.click(screen.getByRole("tab", { name: "Artefacts" }));
  fireEvent.click(await screen.findByRole("button", { name: /drafts/ }));
  await screen.findByRole("heading", { name: draft.path });
  fireEvent.click(screen.getByRole("button", { name: `${action} artefact` }));
  return screen.getByRole("dialog", { name: `${action} artefact` });
}

function liveOpen(artefact: Artefact) {
  act(() => useWorkspace.getState().applyFrame({
    type: "artefact_open", channel_id: channel.channel_id, artefact: { ...artefact, cwd: channel.cwd },
  }));
}

it.each([
  { action: "Delete", next: finalPlan }, { action: "Delete", next: finalSummary },
  { action: "Rename", next: finalPlan }, { action: "Rename", next: finalSummary },
] as const)("closes a pending $action when a live event opens $next.path", async ({ action, next }) => {
  mocks.artefacts.mockResolvedValue([draft, next]);
  mount();
  const dialog = await confirmDraft(action);
  if (action === "Rename") fireEvent.change(within(dialog).getByLabelText("Filename"), { target: { value: "next.md" } });

  liveOpen(next);

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(await screen.findByRole("heading", { name: next.path })).toBeTruthy();
  expect(mocks.deleteArtefact).not.toHaveBeenCalled();
  expect(mocks.renameArtefact).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: `${action} artefact` }));
  expect(screen.getByRole("dialog", { name: `${action} artefact` }).textContent).toContain(next.path);
});

it.each([
  { change: "disappears", listing: [], visible: /no longer in this channel/ },
  { change: "is replaced at the same path", listing: [{ ...draft, revision: "2" }], visible: draft.path },
])("closes confirmation when the draft $change", async ({ listing, visible }) => {
  const { client } = mount();
  await confirmDraft("Delete");
  mocks.artefacts.mockResolvedValue(listing);

  await act(async () => client.refetchQueries({ queryKey: ["artefacts"] }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText(visible)).toBeTruthy();
  expect(mocks.deleteArtefact).not.toHaveBeenCalled();
});

it.each([
  { ...channel, cwd: "/other-project" },
  { ...channel, channel_id: "c2" },
])("drops the confirmation when the panel changes to $channel_id at $cwd", async (nextChannel) => {
  const { showChannel } = mount();
  await confirmDraft("Delete");

  showChannel(nextChannel);

  expect(await screen.findByRole("button", { name: /drafts/ })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(mocks.deleteArtefact).not.toHaveBeenCalled();
});

it.each(["Rename", "Delete"] as const)("completes an unchanged %s and still opens live artefacts", async (action) => {
  mount();
  const dialog = await confirmDraft(action);
  if (action === "Rename") fireEvent.change(within(dialog).getByLabelText("Filename"), { target: { value: "next.md" } });
  fireEvent.click(within(dialog).getByRole("button", { name: action }));
  if (action === "Rename") expect(mocks.renameArtefact).toHaveBeenCalledExactlyOnceWith(channel.channel_id, draft.path, "next.md");
  else expect(mocks.deleteArtefact).toHaveBeenCalledExactlyOnceWith(channel.channel_id, draft.path);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  mocks.artefacts.mockResolvedValue([finalSummary]);
  liveOpen(finalSummary);

  expect(await screen.findByRole("heading", { name: finalSummary.path })).toBeTruthy();
});
