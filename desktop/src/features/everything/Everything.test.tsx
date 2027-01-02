import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, ChannelSummary, EverythingProposal, EverythingSchedule, EverythingState } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { Sidebar } from "../sidebar/Sidebar";
import { AppLooks, ChangeCard, HeldWorkCard } from "./AppCards";
import { Typing } from "./ChatView";
import { EverythingPanel } from "./EverythingPanel";
import { EverythingSetup } from "./EverythingSetup";
import { ProposalCard } from "./ProposalCard";
import { QuestionCard } from "./QuestionCard";
import { ScheduleNotes } from "./RepeatingWork";
import { TaskChip } from "./TaskChip";

const api = vi.hoisted(() => ({
  sendMessage: vi.fn(), approveProposal: vi.fn(), declineProposal: vi.fn(), setupEverything: vi.fn(), updateEverything: vi.fn(),
  connectEverything: vi.fn(), disconnectEverything: vi.fn(), summarizeForEverything: vi.fn(), channels: vi.fn(), agentStatuses: vi.fn(),
  harnesses: vi.fn(), approveRequest: vi.fn(), declineRequest: vi.fn(), pauseSchedule: vi.fn(), deleteSchedule: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api, ApiError: class extends Error {}, isRemoteConnection: () => false, isTauri: () => false, quitWorkspace: vi.fn() }));
vi.mock("../../components/TopBar", () => ({ TopBarSlot: () => null }));

const agent = (id: string, handle: string) => ({ agent_id: id, handle, name: handle, description: "", hue: 0, avatar: null, harness: "claude", model: "sonnet",
  retired_at: null, created_at: id, dm_channel_id: null }) as unknown as Agent;
const channel = (id: string, name: string, extra: Partial<ChannelSummary> = {}) => ({ channel_id: id, kind: "channel", name, archived_at: null,
  members: [], active_runs: [], unread_count: 0, preview: null, last_activity_at: "2026-12-24T10:00:00Z", created_at: "2026-12-24T10:00:00Z",
  ...extra }) as unknown as ChannelSummary;
const state = (extra: Partial<EverythingState> = {}): EverythingState => ({ channel_id: "home", alias: "chief", agent_id: "a1", activity: null, tasks: [],
  channels: [{ channel_id: "c1", purpose: null, summary: "Auth work", summary_status: "ready", summary_error: null, summary_updated_at: "2026-12-24T10:00:00Z" }], ...extra });
const agents = { a1: agent("a1", "otto"), a2: agent("a2", "mara") };
const proposal: EverythingProposal = {
  proposal_id: "p1", kind: "channel", name: "podcast", reason: "Nothing fits", purpose: "Audio", agent_ids: ["a2"], primary: "sona", cwd: null,
  new_agents: [{ handle: "sona", name: "Sona", description: "Edits audio", harness: "claude", model: "haiku", system_prompt: "" }], first_task: null,
};

function mount(node: ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset().mockResolvedValue([]);
  useWorkspace.setState({ agents, statuses: {}, everything: state(), channels: {
    home: channel("home", "Everything", { everything: true }), c1: channel("c1", "backend"), c2: channel("c2", "design"),
  } });
  useUi.setState({ view: { kind: "home" }, detailOpen: false, detailTab: "agents", sideChannel: null });
});
afterEach(cleanup);

it("moves the typing text on while a step takes long, then stays on the last line", () => {
  vi.useFakeTimers();
  try {
    render(<Typing lines={["Working on it", "Still on it"]} alias="chief" />);
    expect(screen.getByRole("status").textContent).toContain("Working on it…");
    for (let i = 0; i < 3; i++) act(() => vi.advanceTimersByTime(4000));
    expect(screen.getByRole("status").textContent).toContain("Still on it…");
  } finally {
    vi.useRealTimers();
  }
});

it("answers a question with a suggestion or the person's own words", async () => {
  mount(<QuestionCard channelId="home" seq={4} question={{ question: "Who for?", options: ["Customers"] }} answer={undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Customers" }));
  await waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith("home", { text: "Customers", answers_seq: 4 }));
  const own = screen.getByLabelText("Your own answer");
  await waitFor(() => expect(own).toHaveProperty("disabled", false));
  fireEvent.change(own, { target: { value: " Everyone " } });
  fireEvent.submit(own.closest("form")!);
  await waitFor(() => expect(api.sendMessage).toHaveBeenLastCalledWith("home", { text: "Everyone", answers_seq: 4 }));
});

it("creates a proposed channel with the person's edits", async () => {
  mount(<ProposalCard seq={5} proposal={proposal} agents={agents} response={undefined} onOpenChannel={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "#show" } });
  fireEvent.click(screen.getByRole("button", { name: /mara/ }));
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.change(screen.getByLabelText("Handle"), { target: { value: "sonar" } });
  fireEvent.click(screen.getByRole("button", { name: "Create channel" }));
  await waitFor(() => expect(api.approveProposal).toHaveBeenCalledWith(5, "p1", {
    name: "show", cwd: "", agent_ids: [], primary: "sonar", new_agents: [{ ...proposal.new_agents[0], handle: "sonar" }],
  }));
});

it("needs a leader before a channel can be created, and shows why the server refused", async () => {
  api.approveProposal.mockRejectedValue(new Error("@sona is already taken"));
  mount(<ProposalCard seq={5} proposal={proposal} agents={agents} response={undefined} onOpenChannel={vi.fn()} />);
  const create = screen.getByRole("button", { name: "Create channel" });
  fireEvent.click(screen.getByRole("button", { name: "Include sona" }));
  expect(create).toHaveProperty("disabled", true);
  fireEvent.keyDown(screen.getByLabelText("Primary agent"), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /^mara/ }));
  expect(create).toHaveProperty("disabled", false);
  fireEvent.click(create);
  expect((await screen.findByRole("alert")).textContent).toBe("@sona is already taken");
});

it("shows a decided proposal without its form", () => {
  const open = vi.fn();
  mount(<ProposalCard seq={5} proposal={proposal} agents={agents} onOpenChannel={open}
    response={{ target_seq: 5, proposal_id: "p1", decision: "approved", text: "", channel_id: "c9" }} />);
  expect(screen.queryByRole("button", { name: "Create channel" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open channel" }));
  expect(open).toHaveBeenCalledWith("c9");
});

const change = { request_id: "r1", app: "gmail", app_name: "Gmail", tool: "GMAIL_SEND_EMAIL", action: "Send email", deletes: false,
  arguments: { recipient_email: "maya@example.com", cc: ["a@example.com", "b@example.com"], body: "Line one\nLine two", is_html: false } };
const answered = (decision: "approved" | "declined" | "done" | "failed" | "unknown", error?: string) =>
  ({ target_seq: 7, proposal_id: "r1", decision, text: "", ...(error ? { error } : {}) });

it("shows a change in full and makes it only on Approve", async () => {
  mount(<ChangeCard seq={7} change={change} response={undefined} />);
  const card = screen.getByRole("group", { name: "Approve in Gmail: Send email" });
  for (const text of ["Recipient email", "maya@example.com", "a@example.com, b@example.com", "Line one", "Line two", "Is html"]) expect(card.textContent).toContain(text);
  expect(card.textContent).not.toContain("deletes");
  api.approveRequest.mockRejectedValueOnce(new Error("this was already answered"));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect((await screen.findByRole("alert")).textContent).toContain("already answered");
  expect(api.approveRequest).toHaveBeenCalledWith(7, "r1");
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  await waitFor(() => expect(api.declineRequest).toHaveBeenCalledWith(7, "r1"));
});

it("tells what became of a change", () => {
  const states = [["approved", "Working on it"], ["done", "Done"], ["declined", "Not done"], ["failed", "Not done"], ["unknown", "May have been done"]] as const;
  for (const [decision, text] of states) {
    mount(<ChangeCard seq={7} change={change} response={answered(decision, decision === "unknown" ? "No answer came." : undefined)} />);
    expect(screen.getByRole("status").textContent).toContain(text);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    if (decision === "unknown") expect(screen.getByText(/Check in Gmail before you try again/)).toBeTruthy();
    cleanup();
  }
  mount(<ChangeCard seq={7} change={{ ...change, deletes: true }} response={undefined} />);
  expect(screen.getByText(/This deletes something/)).toBeTruthy();
});

it("shows the whole briefing of held work before it starts", async () => {
  const work = { request_id: "r2", type: "delegate" as const, title: "Fix zoom", prompt: "Fix the zoom on small phones.", channel: "c1", channel_name: "backend", agent: "a2" };
  const open = vi.fn();
  mount(<HeldWorkCard seq={7} work={work} agents={agents} response={undefined} onOpenChannel={open} />);
  expect(screen.getByRole("group").textContent).toContain("Fix the zoom on small phones.");
  expect(screen.getByRole("group").textContent).toContain("backend · mara");
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(api.approveRequest).toHaveBeenCalledWith(7, "r2"));
  cleanup();
  mount(<HeldWorkCard seq={7} work={work} agents={agents} response={answered("approved")} onOpenChannel={open} />);
  fireEvent.click(screen.getByRole("button", { name: "Open channel" }));
  expect(open).toHaveBeenCalledWith("c1");
});

it("names each app it looked in once, with what it asked", () => {
  const look = (action: string, args: Record<string, unknown>) => ({ app: "gmail", app_name: "Gmail", action, arguments: args });
  mount(<AppLooks looks={[look("Fetch emails", { query: "from:maya" }), look("Fetch message", { message_id: "m1" })]} />);
  expect(screen.getByText("Looked in Gmail")).toBeTruthy();
  expect(screen.getByText("from:maya")).toBeTruthy();
});

it("opens running work at the newest message and finished work at the request", () => {
  const open = vi.fn();
  const task = { task_id: "t1", source_seq: 2, channel_id: "c1", channel_name: "backend", agent_id: "a2", title: "Fix login",
    status: "running", error: null, message_seq: 7 } as const;
  useWorkspace.setState({ everything: state({ tasks: [{ task_id: "t1", channel_id: "c1", status: "running",
    agents: [{ agent_id: "a2", run_id: "r1", status: "running", activity: "Reading login.ts" }] }] }) });
  mount(<TaskChip task={task} agents={agents} onOpen={open} />);
  expect(screen.getByText("mara · Reading login.ts")).toBeTruthy();
  fireEvent.click(screen.getByRole("button"));
  expect(open).toHaveBeenLastCalledWith("c1", undefined);
  cleanup();
  useWorkspace.setState({ everything: state() });
  mount(<TaskChip task={{ ...task, status: "finished" }} agents={agents} onOpen={open} />);
  fireEvent.click(screen.getByRole("button", { name: /Done by mara/ }));
  expect(open).toHaveBeenLastCalledWith("c1", 7);
});

it("shows a task's details on the first tap where nothing can hover, and opens it on the second", () => {
  const open = vi.fn();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(hover: none)" }));
  try {
    mount(<TaskChip task={{ task_id: "t1", source_seq: 2, channel_id: "c1", channel_name: "backend", agent_id: "a2", title: "Fix login",
      status: "finished", error: null, message_seq: 7 }} agents={agents} onOpen={open} />);
    const chip = screen.getByRole("button", { name: /Fix login/ });
    fireEvent.click(chip);
    expect(open).not.toHaveBeenCalled();
    expect(chip.classList.contains("is-grown")).toBe(true);
    // Lifting the finger also leaves the button, just before the click.
    const lift = new MouseEvent("pointerout", { bubbles: true });
    Object.defineProperty(lift, "pointerType", { value: "touch" });
    fireEvent(chip, lift);
    fireEvent.click(chip);
    expect(open).toHaveBeenCalledWith("c1", 7);
    expect(chip.classList.contains("is-grown")).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("sets up with an agent, no channel preselected, and the chosen alias", async () => {
  useWorkspace.setState({ everything: state({ channel_id: null, agent_id: null, channels: [] }) });
  api.setupEverything.mockResolvedValue(state());
  mount(<EverythingSetup />);
  const start = screen.getByRole("button", { name: "Start chatting" });
  expect(start).toHaveProperty("disabled", true);
  expect(screen.getAllByRole("button", { pressed: false }).map((row) => row.textContent)).toEqual(["backend", "design"]);
  fireEvent.click(screen.getByRole("radio", { name: /otto/ }));
  fireEvent.click(screen.getByRole("button", { name: /backend/ }));
  fireEvent.click(start);
  await waitFor(() => expect(api.setupEverything).toHaveBeenCalledWith({ agent_id: "a1", channel_ids: ["c1"], alias: "chief" }));
});

it("connects, refreshes and disconnects channels from its panel", async () => {
  mount(<EverythingPanel state={state()} onOpenChannel={vi.fn()} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "Connect a channel" }), { key: "Enter" });
  const design = await screen.findByRole("menuitem");
  expect(design.textContent).toBe("design");
  fireEvent.click(design);
  await waitFor(() => expect(api.connectEverything).toHaveBeenCalledWith("c2"));
  const actions = screen.getByRole("button", { name: "Actions for backend" });
  fireEvent.keyDown(actions, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Update summary" }));
  await waitFor(() => expect(api.summarizeForEverything).toHaveBeenCalledWith("c1"));
  await waitFor(() => expect(actions).toHaveProperty("disabled", false));
  fireEvent.keyDown(actions, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Disconnect" }));
  await waitFor(() => expect(api.disconnectEverything).toHaveBeenCalledWith("c1"));
});

it("shows what a connected channel is for, and its full summary on request", () => {
  const summary = "Auth work.\n\n### Open\n- **mara** has the login fix";
  mount(<EverythingPanel state={state({ channels: [{ ...state().channels[0], summary }] })} onOpenChannel={vi.fn()} />);
  expect(screen.getByText("Auth work.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Open" })).toBeNull();
  const toggle = screen.getByRole("button", { name: "Show the summary of backend" });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("heading", { name: "Open" })).toBeTruthy();
  expect(screen.getByText(/has the login fix/)).toBeTruthy();
});

it("offers another try when a summary failed", async () => {
  mount(<EverythingPanel state={state({ channels: [{ ...state().channels[0], summary: "", summary_status: "failed", summary_error: "The CLI timed out" }] })}
    onOpenChannel={vi.fn()} />);
  expect(screen.getByText("The CLI timed out")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(api.summarizeForEverything).toHaveBeenCalledWith("c1"));
});

it("pins Everything in the sidebar and keeps it out of the channel list", () => {
  mount(<Sidebar />);
  expect(screen.getAllByRole("button", { name: /Everything/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /Everything/ }));
  expect(useUi.getState().view).toMatchObject({ kind: "channel", channelId: "home" });
  act(() => useWorkspace.setState({ everything: state({ channel_id: null }), channels: {} }));
  fireEvent.click(screen.getByRole("button", { name: "Everything, not set up" }));
  expect(useUi.getState().view).toEqual({ kind: "everything" });
});

it("closes the side conversation when the person moves on", () => {
  useUi.getState().openSideChannel("c1", 7);
  expect(useUi.getState()).toMatchObject({ detailOpen: true, detailTab: "channel", sideChannel: { channelId: "c1", anchorSeq: 7 } });
  useUi.getState().openChannel("c2");
  expect(useUi.getState()).toMatchObject({ detailTab: "agents", sideChannel: null });
});

const schedule = (extra: Partial<EverythingSchedule> = {}): EverythingSchedule => ({ schedule_id: "s1", title: "Morning check", prompt: "Say what needs me.",
  days: ["mon", "tue", "wed", "thu", "fri"], time: "09:00", paused: false, last_at: null, next_at: "2999-01-01T09:00:00Z", ...extra });

it("lists repeating work and pauses or resumes it", async () => {
  mount(<EverythingPanel state={state({ schedules: [schedule(), schedule({ schedule_id: "s2", title: "Weekly sum", days: ["fri"], paused: true, next_at: null })] })} onOpenChannel={vi.fn()} />);
  expect(screen.getByRole("listitem", { name: "Morning check" }).textContent).toContain("Weekdays at 09:00 · next ");
  expect(screen.getByRole("listitem", { name: "Weekly sum" }).textContent).toContain("Fri at 09:00 · Paused");
  fireEvent.click(screen.getByRole("button", { name: "Pause Morning check" }));
  await waitFor(() => expect(api.pauseSchedule).toHaveBeenCalledWith("s1", true));
  fireEvent.click(screen.getByRole("button", { name: "Resume Weekly sum" }));
  await waitFor(() => expect(api.pauseSchedule).toHaveBeenCalledWith("s2", false));
});

it("deletes repeating work only after asking", async () => {
  mount(<EverythingPanel state={state({ schedules: [schedule()] })} onOpenChannel={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Delete Morning check" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.deleteSchedule).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete Morning check" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(api.deleteSchedule).toHaveBeenCalledWith("s1"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("says how to start repeating work, and nothing when the backend can't", () => {
  mount(<EverythingPanel state={state({ schedules: [] })} onOpenChannel={vi.fn()} />);
  expect(screen.getByText(/Ask in the chat/)).toBeTruthy();
  cleanup();
  mount(<EverythingPanel state={state()} onOpenChannel={vi.fn()} />);
  expect(screen.queryByText("Repeating work")).toBeNull();
});

it("shows under a reply what was saved, and opens the list", () => {
  render(<ScheduleNotes changes={[{ change: "added", schedule_id: "s1", title: "Morning check", days: ["mon", "tue", "wed", "thu", "fri"], time: "09:00" },
    { change: "removed", schedule_id: "s2", title: "Old", days: ["sat", "sun"], time: "10:00" }]} />);
  expect(screen.getByText("Removed: Old · Weekends at 10:00")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Morning check · Weekdays at 09:00" }));
  expect(useUi.getState().detailOpen).toBe(true);
});
