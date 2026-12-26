import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectionService, ConnectionsState } from "../../api/types";
import { useWorkspace } from "../../store/workspace";
import { AppsSettings } from "./AppsSettings";

const mocks = vi.hoisted(() => {
  class ApiError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
  return { ApiError, openExternal: vi.fn(), api: { connections: vi.fn(), setConnectionKey: vi.fn(), removeConnectionKey: vi.fn(),
    connectService: vi.fn(), setServiceAccess: vi.fn(), disconnectService: vi.fn() } };
});
vi.mock("../../api/client", () => ({ api: mocks.api, ApiError: mocks.ApiError, isTauri: () => false }));
vi.mock("../../lib/external", () => ({ openExternal: mocks.openExternal }));

const service = (extra: Partial<ConnectionService> = {}): ConnectionService =>
  ({ id: "gmail", name: "Gmail", description: "Mail in your Google account", status: "disconnected", access: "read", ...extra });
const state = (extra: Partial<ConnectionsState> = {}): ConnectionsState =>
  ({ configured: true, key_storage: "keychain", error: null, services: [service()], ...extra });
const frame = (connections: ConnectionsState) => act(() => useWorkspace.setState({ connections }));

function mount(connections: ConnectionsState, localAdmin = true) {
  mocks.api.connections.mockResolvedValue(connections);
  useWorkspace.setState({ connections });
  render(<AppsSettings localAdmin={localAdmin} />);
}

beforeEach(() => mocks.openExternal.mockResolvedValue(undefined));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("asks for the person's own key first, says what Composio keeps, and forgets what was typed", async () => {
  mount(state({ configured: false, key_storage: null }));
  expect(screen.queryByText("Gmail")).toBeNull();
  expect(screen.getByText(/for up to a year\. Its free plan can't turn that off/)).not.toBeNull();
  const field = screen.getByLabelText("Project API key") as HTMLInputElement;
  expect(field.type).toBe("password");
  mocks.api.setConnectionKey.mockRejectedValueOnce(new Error("Composio didn't accept this key."));
  fireEvent.change(field, { target: { value: " made-up " } });
  fireEvent.submit(field.closest("form")!);
  expect((await screen.findByRole("alert")).textContent).toBe("Composio didn't accept this key.");
  mocks.api.setConnectionKey.mockResolvedValueOnce(state());
  fireEvent.submit(field.closest("form")!);
  expect(await screen.findByText("Gmail")).not.toBeNull();
  expect(mocks.api.setConnectionKey).toHaveBeenLastCalledWith("made-up");
  expect(screen.queryByLabelText("Project API key")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
  expect((screen.getByLabelText("Project API key") as HTMLInputElement).value).toBe("");
});

it("shows each app's own logo, and a plain icon for an app it doesn't know", async () => {
  mount(state({ services: ["gmail", "googledrive", "outlook", "one_drive", "newer"].map((id) => service({ id, name: id })) }));
  const rows = await screen.findAllByRole("listitem");
  const logos = rows.slice(0, 5).map((row) => row.querySelector("img.app-logo")?.getAttribute("src"));
  expect(new Set(logos.slice(0, 4)).size).toBe(4);
  expect(logos.slice(0, 4).every(Boolean)).toBe(true);
  expect(logos[4]).toBeUndefined();
  expect(rows[4].querySelector("svg.app-logo")).not.toBeNull();
});

it("opens the sign-in page and waits for the server to say it's connected", async () => {
  mount(state());
  mocks.api.connectService.mockResolvedValue({ url: "https://connect.example/1", connections: state({ services: [service({ status: "waiting" })] }) });
  fireEvent.click(await screen.findByRole("button", { name: "Connect Gmail" }));
  await waitFor(() => expect(mocks.openExternal).toHaveBeenCalledWith("https://connect.example/1"));
  // A browser can block the page it opens by itself, so the link stays.
  expect((await screen.findByRole("link", { name: /Open the sign-in page/ })).getAttribute("href")).toBe("https://connect.example/1");
  expect(screen.getByText("Waiting for you")).not.toBeNull();
  frame(state({ services: [service({ status: "connected" })] }));
  expect(screen.getByText("Connected")).not.toBeNull();
  expect(screen.queryByRole("link", { name: /Open the sign-in page/ })).toBeNull();
});

it("starts read only and changes access or disconnects through the server", async () => {
  mount(state({ services: [service({ status: "connected" })] }));
  const access = await screen.findByRole("group", { name: "What agents can do in Gmail" });
  expect(within(access).getByRole("button", { name: "Read only" }).getAttribute("aria-pressed")).toBe("true");
  mocks.api.setServiceAccess.mockResolvedValue(state({ services: [service({ status: "connected", access: "full" })] }));
  fireEvent.click(within(access).getByRole("button", { name: "Read and change" }));
  await waitFor(() => expect(mocks.api.setServiceAccess).toHaveBeenCalledWith("gmail", "full"));
  await waitFor(() => expect(within(access).getByRole("button", { name: "Read and change" }).getAttribute("aria-pressed")).toBe("true"));
  mocks.api.disconnectService.mockResolvedValue(state());
  fireEvent.click(screen.getByRole("button", { name: "Disconnect Gmail" }));
  expect(await screen.findByRole("button", { name: "Connect Gmail" })).not.toBeNull();
});

it("leaves the key to the workspace computer and shows a key that stopped working", async () => {
  mount(state({ error: "Composio no longer accepts your key." }), false);
  expect((await screen.findByRole("alert")).textContent).toBe("Composio no longer accepts your key.");
  expect(screen.getByText(/on the computer that runs this workspace/)).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Replace key" })).toBeNull();
});

it("asks for a restart when the backend predates connected apps", async () => {
  useWorkspace.setState({ connections: null });
  mocks.api.connections.mockRejectedValue(new mocks.ApiError(404, "not_found", "Not Found"));
  render(<AppsSettings localAdmin />);
  expect((await screen.findByRole("alert")).textContent).toMatch(/Quit Lgt and start it again/);
});
