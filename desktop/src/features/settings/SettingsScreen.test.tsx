import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Harness, WorkspaceSettings } from "../../api/types";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { SettingsScreen } from "./SettingsScreen";

const mocks = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  }
  return {
    ApiError,
    api: { connectionInfo: vi.fn(), harnesses: vi.fn(), workspaceSettings: vi.fn(), setCheckpointSummarizer: vi.fn(),
      updateMe: vi.fn(), devices: vi.fn(), finishedWork: vi.fn(), setFinishedWork: vi.fn() },
  };
});
vi.mock("../../api/client", () => ({
  api: mocks.api, ApiError: mocks.ApiError, backendUrl: () => "http://127.0.0.1:8000", isRemoteConnection: () => false, isTauri: () => false,
  forgetPairedConnection: vi.fn(), savePairedConnection: vi.fn(),
}));
vi.mock("../../components/ProviderLogo", () => ({ ProviderLogo: () => <span /> }));
vi.mock("../../components/TopBar", () => ({ TopBarSlot: () => null }));

function harness(id: "claude" | "codex", models: string[]): Harness {
  return {
    harness: id, found: true, path: id, version: "1.0.0", auth: "signed_in", error: null,
    capabilities: {} as Harness["capabilities"], tools: [],
    models: models.map((model) => ({ id: model, label: model.replace("-", " "), description: `${model} model`,
      default: false, reasoning_modes: [], default_reasoning_effort: null })),
  };
}

function settings(harnessId: "claude" | "codex", model: string | null): WorkspaceSettings {
  return {
    checkpoint_summarizer: { harness: harnessId, model, default_models: { claude: "haiku", codex: null } },
    checkpoints: { default_mode: "deferred", threshold_chars: 100000, tail_chars: 25000, summary_chars: 10000 },
  };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><SettingsScreen /></QueryClientProvider>);
}

beforeEach(() => {
  mocks.api.connectionInfo.mockResolvedValue({ device_id: null, local_admin: false });
  mocks.api.harnesses.mockResolvedValue([harness("claude", ["sonnet", "haiku"]), harness("codex", ["gpt-one", "gpt-two"])]);
  useUi.setState({ view: { kind: "settings", section: "checkpoints" } });
  useWorkspace.setState({ workspaceSettings: settings("claude", null) });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("saves the summarizer CLI and model and shows what the server saved", async () => {
  mocks.api.setCheckpointSummarizer.mockResolvedValueOnce(settings("codex", null));
  mount();
  const codex = await screen.findByRole("radio", { name: /Codex/ });
  expect(screen.getByRole("radio", { name: /Claude Code/ }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByRole("button", { name: "default · haiku" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/tries Codex with its default model/)).not.toBeNull();

  fireEvent.click(codex);
  await waitFor(() => expect(mocks.api.setCheckpointSummarizer).toHaveBeenCalledWith("codex", null));
  await waitFor(() => expect(codex.getAttribute("aria-checked")).toBe("true"));
  expect(screen.getByText("Leaves the choice to the Codex CLI.")).not.toBeNull();

  mocks.api.setCheckpointSummarizer.mockResolvedValueOnce(settings("codex", "gpt-two"));
  fireEvent.click(screen.getByRole("button", { name: "gpt two" }));
  await waitFor(() => expect(mocks.api.setCheckpointSummarizer).toHaveBeenLastCalledWith("codex", "gpt-two"));
  await waitFor(() => expect(screen.getByRole("button", { name: "gpt two" }).getAttribute("aria-pressed")).toBe("true"));
  expect(screen.getByText("gpt two · gpt-two model")).not.toBeNull();
  // Device administration is only for the workspace computer.
  expect(screen.queryByRole("button", { name: "Devices" })).toBeNull();
});

it("keeps the saved choice and explains a rejected one", async () => {
  mocks.api.setCheckpointSummarizer.mockRejectedValueOnce(new Error("model sonnet is not offered by claude"));
  mount();
  const sonnet = await screen.findByRole("button", { name: "sonnet" });
  fireEvent.click(sonnet);
  expect(await screen.findByRole("alert")).not.toBeNull();
  expect(sonnet.getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("button", { name: "default · haiku" }).getAttribute("aria-pressed")).toBe("true");
});

it("asks for a restart when the backend predates workspace settings", async () => {
  useWorkspace.setState({ workspaceSettings: null });
  mocks.api.workspaceSettings.mockRejectedValue(new mocks.ApiError(404, "not_found", "Not Found"));
  mount();
  expect((await screen.findByRole("alert")).textContent).toMatch(/Quit Lgt and start it again/);
});

it("opts in through Settings and waits for the server's inbox snapshot", async () => {
  useUi.setState({ view: { kind: "settings", section: "finished-work" } });
  useWorkspace.setState({ finishedWork: { enabled: false, items: [] } });
  mocks.api.setFinishedWork.mockResolvedValue({ enabled: true, items: [] });
  mount();
  const toggle = screen.getByRole("switch", { name: "Show Finished work inbox" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle);
  await waitFor(() => expect(mocks.api.setFinishedWork).toHaveBeenCalledWith(true));
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  act(() => useWorkspace.getState().applyFrame({ type: "finished_work", enabled: true, items: [] }));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});
