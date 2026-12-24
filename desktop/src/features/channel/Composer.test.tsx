import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addArtefactToDraft, Composer } from "./Composer";
import type { ReplyDraft } from "./ReplyQuote";
import type { Agent } from "../../api/types";

const mocks = vi.hoisted(() => ({
  commands: vi.fn(), channelSkills: vi.fn(), sendMessage: vi.fn(),
  uploadAttachment: vi.fn(), attachArtefact: vi.fn(), deleteAttachment: vi.fn(), reportError: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api: mocks }));
const store = vi.hoisted(() => ({ everything: null as { channel_id: string | null; alias: string } | null }));
vi.mock("../../store/workspace", () => ({ reportError: mocks.reportError, useWorkspace: (select: (state: typeof store) => unknown) => select(store) }));

let conversation = 0;
beforeEach(() => {
  vi.resetAllMocks();
  store.everything = null;
  mocks.commands.mockResolvedValue([]);
  mocks.channelSkills.mockResolvedValue({ skills: [], errors: [], kind: "channel" });
  mocks.sendMessage.mockResolvedValue({});
  mocks.deleteAttachment.mockResolvedValue(undefined);
});
afterEach(cleanup);

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function quote(seq: number, text: string): ReplyDraft {
  return { reply_to_seq: seq, reply_selection: text,
    quote: { seq, text, author_id: "agent", author_kind: "agent", author_handle: "agent",
      selected: true, truncated: false } };
}

const reviewer: Agent = {
  agent_id: "reviewer-id", handle: "reviewer", name: "Reviewer", description: "Reviews drafts", harness: "custom",
  model: "", system_prompt: "", allowed_tools: [], default_cwd: null, permission_mode: "",
  created_at: "", updated_at: "", avatar: { style: "critters", seed: "reviewer" }, hue: 0,
  extra_args: [], command: [], retired_at: null, dm_channel_id: null,
};

function setup(allowMentions: boolean, initialReply: ReplyDraft | null = null, initialMembers: Agent[] = []) {
  const channelId = `composer-test-${++conversation}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClearReply = vi.fn();
  let members = initialMembers;
  const composer = (reply: ReplyDraft | null) => <QueryClientProvider client={client}>
    <Composer channelId={channelId} label="Message" members={members} allowMentions={allowMentions}
      reply={reply} replyLoading={false} displayName="You" onClearReply={onClearReply} />
  </QueryClientProvider>;
  let view = render(composer(initialReply));
  return {
    channelId, onClearReply,
    setReply: (reply: ReplyDraft) => view.rerender(composer(reply)),
    setMembers: (agents: Agent[]) => { members = agents; view.rerender(composer(initialReply)); },
    remount: () => {
      view.unmount();
      view = render(composer(initialReply));
    },
  };
}

const textbox = () => screen.getByRole<HTMLTextAreaElement>("textbox");
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const type = (value: string) => fireEvent.change(textbox(), { target: { value, selectionStart: value.length } });
const pasteFile = (name: string) => fireEvent.paste(textbox(), {
  clipboardData: { files: [new File(["file"], name, { type: "text/plain" })] },
});
const recipientPicker = () => screen.getByRole("button", { name: /^Send once to/ });

function chooseRecipient(label: string) {
  fireEvent.keyDown(recipientPicker(), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("menuitemradio", { name: label }));
}

describe("composer sends", () => {
  it("keeps the one-time recipient with a failed draft, then clears it from newer text after retry", async () => {
    const { channelId, remount } = setup(true, null, [reviewer]);
    const failed = new Error("Could not send");
    const retry = deferred();
    mocks.sendMessage.mockRejectedValueOnce(failed).mockReturnValueOnce(retry.promise);
    type("Review this draft");
    chooseRecipient("@reviewer");
    await act(async () => { fireEvent.click(send()); });

    remount();
    expect(mocks.reportError).toHaveBeenCalledWith(failed);
    expect(recipientPicker().textContent).toBe("Send once to @reviewer");
    expect(textbox().value).toBe("Review this draft");
    fireEvent.click(send());
    type("Continue the original work");
    await act(async () => retry.resolve());
    expect(recipientPicker().textContent).toBe("Send once to");
    expect(textbox().value).toBe("Continue the original work");
    await act(async () => { fireEvent.click(send()); });
    const routed = { text: "Review this draft", attachments: [], send_once_to: "reviewer-id" };
    expect(mocks.sendMessage.mock.calls).toEqual([[channelId, routed], [channelId, routed],
      [channelId, { text: "Continue the original work", attachments: [] }]]);
  });

  it("requires a new choice when a recipient becomes unavailable and keeps the draft", async () => {
    const { channelId, setMembers } = setup(true, null, [reviewer]);
    type("Review this draft");
    chooseRecipient("@reviewer");
    setMembers([{ ...reviewer, retired_at: "2026-12-22" }]);
    expect(recipientPicker().textContent).toBe("Send once to @reviewer");
    expect(screen.getByRole("status").textContent).toContain("no longer available");
    expect(send().disabled).toBe(true);
    chooseRecipient("Use channel routing");
    expect(textbox().value).toBe("Review this draft");
    await act(async () => { fireEvent.click(send()); });
    expect(mocks.sendMessage).toHaveBeenCalledExactlyOnceWith(channelId, { text: "Review this draft", attachments: [] });
  });

  it("keeps a captured artefact and the chosen recipient in the channel draft until Send", async () => {
    const { channelId, remount } = setup(true);
    const source = { path: "plans/plan.md", revision: "displayed-version" };
    type("@beta Please read this plan");
    mocks.attachArtefact.mockResolvedValue({ attachment_id: "snapshot", filename: "plan.md", size_bytes: 10, source });
    await act(async () => { await addArtefactToDraft(channelId, source); });
    remount();
    expect(textbox().value).toBe("@beta Please read this plan");
    expect(screen.getByText(source.path)).toBeTruthy();
    expect(screen.getByText("Revision displayed-version")).toBeTruthy();
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Remove plan.md" }));
    expect(mocks.deleteAttachment).toHaveBeenCalledWith("snapshot");
    expect(textbox().value).toBe("@beta Please read this plan");
    expect(screen.queryByText(source.path)).toBeNull();
    await act(async () => { await addArtefactToDraft(channelId, source); });
    await act(async () => { fireEvent.click(send()); });
    expect(mocks.sendMessage).toHaveBeenCalledExactlyOnceWith(channelId, {
      text: "@beta Please read this plan", attachments: ["snapshot"],
    });
    expect(screen.queryByText(source.path)).toBeNull();
  });

  it("keeps a newer channel reply and dispatches it exactly once", async () => {
    const first = deferred();
    const second = deferred();
    mocks.sendMessage.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { channelId, setReply, onClearReply } = setup(true, quote(1, "First quote"));

    type("First reply");
    fireEvent.click(send());
    type("Second reply");
    setReply(quote(2, "Second quote"));
    fireEvent.keyDown(textbox(), { key: "Enter" });
    expect(mocks.sendMessage.mock.calls).toEqual([[channelId, {
      text: "First reply", attachments: [], reply_to_seq: 1, reply_selection: "First quote",
    }]]);

    await act(async () => first.resolve());
    expect(textbox().value).toBe("Second reply");
    expect(screen.getByText("Second quote")).toBeTruthy();
    expect(onClearReply).not.toHaveBeenCalled();

    fireEvent.keyDown(textbox(), { key: "Enter" });
    fireEvent.click(send());
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).toHaveBeenLastCalledWith(channelId, {
      text: "Second reply", attachments: [], reply_to_seq: 2, reply_selection: "Second quote",
    });
    await act(async () => second.resolve());
    expect(textbox().value).toBe("");
    expect(onClearReply).toHaveBeenCalledOnce();
  });

  it("preserves a newer DM across remounts before and after the first send completes", async () => {
    const first = deferred();
    mocks.sendMessage.mockReturnValueOnce(first.promise);
    const { channelId, remount } = setup(false);
    type("First DM");
    fireEvent.click(send());
    type("Second DM");
    remount();
    expect(textbox().value).toBe("Second DM");
    expect(send().disabled).toBe(true);
    await act(async () => first.resolve());
    expect(textbox().value).toBe("Second DM");
    expect(send().disabled).toBe(false);
    remount();
    expect(textbox().value).toBe("Second DM");
    expect(mocks.sendMessage.mock.calls).toEqual([[channelId, { text: "First DM", attachments: [] }]]);
  });

  it("clears a successful unedited draft from the editor and on remount", async () => {
    const response = deferred();
    mocks.sendMessage.mockReturnValueOnce(response.promise);
    const { remount } = setup(false);
    type("Ordinary message");
    fireEvent.click(send());
    remount();
    await act(async () => response.resolve());
    expect(textbox().value).toBe("");
    remount();
    expect(textbox().value).toBe("");
    expect(send().disabled).toBe(true);
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
  });

  it("keeps a newer upload across remounts while clearing the submitted attachment and recipient", async () => {
    const first = deferred();
    const upload = deferred<{ attachment_id: string }>();
    mocks.sendMessage.mockReturnValueOnce(first.promise);
    mocks.uploadAttachment.mockResolvedValueOnce({ attachment_id: "old-file" }).mockReturnValueOnce(upload.promise);
    const { channelId, remount } = setup(true, null, [reviewer]);

    type("Message with an attachment");
    chooseRecipient("@reviewer");
    pasteFile("old.txt");
    await waitFor(() => expect(send().disabled).toBe(false));
    remount();
    expect(screen.getByText("old.txt")).toBeTruthy();
    expect(recipientPicker().textContent).toBe("Send once to @reviewer");
    fireEvent.click(send());
    pasteFile("new.txt");
    remount();
    fireEvent.keyDown(textbox(), { key: "Enter" });
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
    await act(async () => first.resolve());
    expect(mocks.sendMessage).toHaveBeenLastCalledWith(channelId, {
      text: "Message with an attachment", attachments: ["old-file"], send_once_to: "reviewer-id",
    });
    expect(textbox().value).toBe("");
    expect(recipientPicker().textContent).toBe("Send once to");
    expect(screen.queryByText("old.txt")).toBeNull();
    expect(screen.getByText("new.txt")).toBeTruthy();
    expect(send().disabled).toBe(true);

    await act(async () => upload.resolve({ attachment_id: "new-file" }));
    await act(async () => { fireEvent.click(send()); });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).toHaveBeenLastCalledWith(channelId, { text: "", attachments: ["new-file"] });
    expect(screen.queryByText("new.txt")).toBeNull();
    expect(mocks.deleteAttachment).not.toHaveBeenCalled();
  });

  it("deletes a discarded upload that finishes after a remount", async () => {
    const upload = deferred<{ attachment_id: string }>();
    mocks.uploadAttachment.mockReturnValueOnce(upload.promise);
    const { remount } = setup(false);

    type("Message without the discarded file");
    pasteFile("discard.txt");
    remount();
    expect(send().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove discard.txt" }));
    expect(send().disabled).toBe(false);
    expect(mocks.deleteAttachment).not.toHaveBeenCalled();

    await act(async () => upload.resolve({ attachment_id: "discarded" }));
    expect(mocks.deleteAttachment).toHaveBeenCalledExactlyOnceWith("discarded");
    expect(screen.queryByText("discard.txt")).toBeNull();
  });

  it("retains a newer draft when the send fails and dispatches it on the next send", async () => {
    const first = deferred();
    const error = new Error("Send failed");
    mocks.sendMessage.mockReturnValueOnce(first.promise);
    const { channelId, remount } = setup(false);

    type("Failed message");
    fireEvent.click(send());
    type("Newer draft");
    await act(async () => first.reject(error));
    expect(mocks.reportError).toHaveBeenCalledOnce();
    expect(mocks.reportError).toHaveBeenCalledWith(error);
    expect(textbox().value).toBe("Newer draft");
    remount();
    expect(textbox().value).toBe("Newer draft");
    await act(async () => { fireEvent.click(send()); });
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage).toHaveBeenLastCalledWith(channelId, { text: "Newer draft", attachments: [] });
    expect(textbox().value).toBe("");
  });
});

describe("Everything's alias", () => {
  const type = (value: string) => {
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value, selectionStart: value.length } });
  };

  it("is suggested in DMs, where agents can't be mentioned", () => {
    store.everything = { channel_id: "home", alias: "chief" };
    setup(false, null, [reviewer]);
    type("ask @");
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      expect.stringContaining("@chief"),
    ]);
  });

  it("follows the members in channels, and is absent until Everything is set up", () => {
    store.everything = { channel_id: "home", alias: "chief" };
    setup(true, null, [reviewer]);
    type("@");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    cleanup();
    store.everything = { channel_id: null, alias: "chief" };
    setup(true, null, [reviewer]);
    type("@");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });
});
