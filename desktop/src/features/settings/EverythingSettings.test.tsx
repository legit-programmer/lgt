import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Agent, ChannelSummary, EverythingState, Harness } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { EverythingSettings } from "./EverythingSettings";

const api = vi.hoisted(() => ({ harnesses: vi.fn(), updateEverything: vi.fn(), connectEverything: vi.fn(), disconnectEverything: vi.fn() }));
vi.mock("../../api/client", () => ({ api, ApiError: class extends Error {}, isRemoteConnection: () => false, isTauri: () => false }));

const modes = [{ id: "high", label: "High", description: "Thinks longer" }];
const harness = (id: string, models: string[], found = true) => ({ harness: id, found, error: null, tools: [], capabilities: {},
  models: models.map((model, index) => ({ id: model, label: model.toUpperCase(), description: `${model} model`, default: index === 1,
    reasoning_modes: modes, default_reasoning_effort: null })) }) as unknown as Harness;
const agent = (id: string, handle: string) => ({ agent_id: id, handle, name: handle, harness: "claude", model: "opus", hue: 0, avatar: null,
  retired_at: null, created_at: id }) as unknown as Agent;
const channel = (id: string, name: string) => ({ channel_id: id, kind: "channel", name, archived_at: null }) as unknown as ChannelSummary;
const state = (extra: Partial<EverythingState> = {}): EverythingState => ({ channel_id: "home", alias: "chief", agent_id: "a1", activity: null, tasks: [],
  runtime: null, check_ups: { enabled: true, every_minutes: 30, last_at: null, running: false },
  channels: [{ channel_id: "c1", purpose: null, summary: null, summary_status: "ready", summary_error: null, summary_updated_at: null }], ...extra });

function mount(everything: EverythingState | null = state()) {
  useWorkspace.setState({ everything, agents: { a1: agent("a1", "otto"), a2: agent("a2", "mara") },
    channels: { c1: channel("c1", "backend"), c2: channel("c2", "design") } });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EverythingSettings /></QueryClientProvider>);
}

/** Radix opens its menu on pointer down, or from the keyboard. */
async function pick(field: string, option: RegExp) {
  const trigger = screen.getByRole("button", { name: new RegExp(`^${field}: `) });
  await waitFor(() => expect(trigger).toHaveProperty("disabled", false));
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: option }));
}

beforeEach(() => {
  for (const call of Object.values(api)) call.mockReset().mockResolvedValue({});
  api.harnesses.mockResolvedValue([harness("claude", ["haiku", "opus"]), harness("codex", ["fast", "deep"]), harness("gemini", ["pro"], false)]);
});
afterEach(cleanup);

it("gives Everything its own backend, model and reasoning, and goes back to the agent's", async () => {
  mount();
  await screen.findByText(/give Everything its own backend/);
  expect(screen.queryByText("Model")).toBeNull();
  await pick("Backend", /Codex/);
  // A backend starts on its default model.
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ runtime: { harness: "codex", model: "deep", reasoning_effort: null } }));
  // Only what the server saved is shown.
  expect(screen.queryByText("Model")).toBeNull();
  act(() => useWorkspace.setState({ everything: state({ runtime: { harness: "codex", model: "deep", reasoning_effort: "high" } }) }));
  await pick("Model", /FAST/);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ runtime: { harness: "codex", model: "fast", reasoning_effort: null } }));
  await pick("Reasoning", /Provider default/);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ runtime: { harness: "codex", model: "deep", reasoning_effort: null } }));
  await pick("Backend", /Same as the agent/);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ runtime: null }));
});

it("changes the agent, the alias and the channels", async () => {
  mount();
  await pick("Agent", /mara/);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ agent_id: "a2" }));
  const alias = screen.getByLabelText("Alias");
  fireEvent.change(alias, { target: { value: "@boss" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", false));
  fireEvent.submit(alias.closest("form")!);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ alias: "boss" }));
  const design = screen.getByRole("button", { name: "design" });
  await waitFor(() => expect(design).toHaveProperty("disabled", false));
  expect(design.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(design);
  await waitFor(() => expect(api.connectEverything).toHaveBeenCalledWith("c2"));
  await waitFor(() => expect(design).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "backend" }));
  await waitFor(() => expect(api.disconnectEverything).toHaveBeenCalledWith("c1"));
});

it("sets how often it checks on its work, and turns that off", async () => {
  mount();
  await pick("At most once every", /^2 hours/);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ check_ups: { enabled: true, every_minutes: 120 } }));
  const toggle = screen.getByRole("switch", { name: "Look after work by itself" });
  await waitFor(() => expect(toggle).toHaveProperty("disabled", false));
  fireEvent.click(toggle);
  await waitFor(() => expect(api.updateEverything).toHaveBeenLastCalledWith({ check_ups: { enabled: false, every_minutes: 30 } }));
});

it("explains a rejected change and keeps what the server has", async () => {
  api.updateEverything.mockRejectedValueOnce(new Error("an agent already uses @mara; choose another alias"));
  mount();
  const alias = screen.getByLabelText("Alias");
  fireEvent.change(alias, { target: { value: "mara" } });
  fireEvent.submit(alias.closest("form")!);
  expect((await screen.findByRole("alert")).textContent).toContain("already uses @mara");
  expect(screen.getByText(/Write @chief/)).not.toBeNull();
});

it("leads to setup first, and says so when the backend is older", () => {
  mount(state({ channel_id: null }));
  fireEvent.click(screen.getByRole("button", { name: "Set up Everything" }));
  expect(useUi.getState().view).toEqual({ kind: "everything" });
  cleanup();
  mount(state({ check_ups: undefined, runtime: undefined }));
  expect(screen.getByRole("alert").textContent).toMatch(/older than the app/);
  expect(screen.getByRole("button", { name: /^Agent: / })).not.toBeNull();
});
