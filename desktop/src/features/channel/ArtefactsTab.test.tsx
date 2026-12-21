import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Artefact, ChannelSummary } from "../../api/types";
import { api, ApiError } from "../../api/client";
import { useUi } from "../../store/ui";
import { useWorkspace } from "../../store/workspace";
import { ArtefactsTab } from "./ArtefactsTab";

vi.mock("../../api/client", () => ({
  api: { artefacts: vi.fn(), artefactContent: vi.fn(), artefactPreview: vi.fn(), attachArtefact: vi.fn(), renameArtefact: vi.fn(), deleteArtefact: vi.fn() },
  assetUrl: (path: string) => `http://localhost:8000${path}`,
  ApiError: class extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  },
}));
const channel = { channel_id: "c1", cwd: "/project" } as ChannelSummary;
const markdown: Artefact = { name: "plan.md", path: "plans/plan.md", kind: "markdown", size_bytes: 20, revision: "1", modified_at: "2026-12-19T10:00:00.000000+00:00" };
const html: Artefact = { ...markdown, name: "chart.html", path: "chart.html", kind: "html" };
function mount(onAttached?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ArtefactsTab channel={channel} onAttached={onAttached} /></QueryClientProvider>);
}
beforeEach(() => {
  vi.resetAllMocks();
  useUi.setState({ selectedArtefact: null, view: { kind: "channel", channelId: "c1" } });
  useWorkspace.setState({ artefactRevision: 0, channels: { c1: channel } });
  vi.mocked(api.artefacts).mockResolvedValue([markdown, html]);
  vi.mocked(api.artefactContent).mockImplementation(async () => new Response("# A substantial plan\n\nNormal Markdown.", {
    headers: { "X-Artefact-Revision": "displayed-version" },
  }));
  vi.mocked(api.artefactPreview).mockResolvedValue({ url: "/artefact-preview/token", revision: "displayed-html" });
});
afterEach(cleanup);
it("lists files from the backend and renders Markdown outside chat", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /plan.md/ }));
  expect(await screen.findByRole("heading", { name: "A substantial plan" })).toBeTruthy();
  expect(useUi.getState().sidebarOpen).toBe(false);
});
it("keeps the backend's newest-first order and shows when each file changed", async () => {
  vi.mocked(api.artefacts).mockResolvedValue([html, markdown]);
  mount();
  const rows = await screen.findAllByRole("button", { name: /\.(md|html)/ });
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["chart.html", "plan.md"]);
  expect(rows[0].querySelector(".artefact-side")?.textContent).toMatch(/HTML · 20 B/);
});
it("uses a separate sandboxed URL for HTML without workspace credentials", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /chart.html/ }));
  await waitFor(() => expect(document.querySelector("iframe")).not.toBeNull());
  const frame = document.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("src")).toBe("http://localhost:8000/artefact-preview/token");
  expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
});
it("shows missing files rather than cached content", async () => {
  useUi.getState().openArtefact("c1", "/project", "gone.md");
  mount();
  expect(await screen.findByText(/no longer in this channel/)).toBeTruthy();
  expect(api.artefactContent).not.toHaveBeenCalled();
});
it("does not show a selection from a previous working directory", async () => {
  useUi.getState().openArtefact("c1", "/old-project", "plan.md");
  mount();
  expect(await screen.findByRole("button", { name: /plan.md/ })).toBeTruthy();
  expect(api.artefactContent).not.toHaveBeenCalled();
});
it("renames using the API and follows the backend rename event", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: /plan.md/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Rename artefact" }));
  fireEvent.change(screen.getByLabelText("Filename"), { target: { value: "next.md" } });
  fireEvent.click(screen.getByRole("button", { name: /^Rename$/ }));
  await waitFor(() => expect(api.renameArtefact).toHaveBeenCalledWith("c1", markdown.path, "next.md"));
  expect(useUi.getState().selectedArtefact?.path).toBe(markdown.path);
});

it("captures the revision shown by the content response and asks for refresh on conflict", async () => {
  const onAttached = vi.fn();
  vi.mocked(api.attachArtefact).mockRejectedValue(new ApiError(409, "artefact_changed", "Refresh the viewer to see the current version."));
  mount(onAttached);
  fireEvent.click(await screen.findByRole("button", { name: /plan.md/ }));
  expect(await screen.findByText(markdown.path)).toBeTruthy();
  expect(await screen.findByText("Revision displayed-version")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Attach this version" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Refresh the viewer");
  expect(api.attachArtefact).toHaveBeenCalledWith("c1", { path: markdown.path, revision: "displayed-version" });
  expect(onAttached).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Attach this version" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Refresh artefacts" }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Attach this version" })).disabled).toBe(false);
});
