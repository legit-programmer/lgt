import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addArtefactToDraft, Composer } from "./Composer";
import type { ReplyDraft } from "./ReplyQuote";

const mocks = vi.hoisted(() => ({
  commands: vi.fn(), channelSkills: vi.fn(), sendMessage: vi.fn(),
  uploadAttachment: vi.fn(), attachArtefact: vi.fn(), deleteAttachment: vi.fn(), reportError: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api: mocks }));
vi.mock("../../store/workspace", () => ({ reportError: mocks.reportError }));

let conversation = 0;
beforeEach(() => {
  vi.resetAllMocks();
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

function setup(allowMentions: boolean, initialReply: ReplyDraft | null = null) {
  const channelId = `composer-test-${++conversation}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClearReply = vi.fn();
  const composer = (reply: ReplyDraft | null) => <QueryClientProvider client={client}>
    <Composer channelId={channelId} label="Message" members={[]} allowMentions={allowMentions}
      reply={reply} replyLoading={false} displayName="You" onClearReply={onClearReply} />
  </QueryClientProvider>;
  let view = render(composer(initialReply));
  return {
    channelId, onClearReply,
    setReply: (reply: ReplyDraft) => view.rerender(composer(reply)),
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

describe("composer sends", () => {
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

  it("preserves a pending upload across remounts while clearing only the submitted attachment", async () => {
    const first = deferred();
    const upload = deferred<{ attachment_id: string }>();
    mocks.sendMessage.mockReturnValueOnce(first.promise);
    mocks.uploadAttachment.mockResolvedValueOnce({ attachment_id: "old-file" }).mockReturnValueOnce(upload.promise);
    const { channelId, remount } = setup(true);

    type("Message with an attachment");
    pasteFile("old.txt");
    await waitFor(() => expect(send().disabled).toBe(false));
    remount();
    expect(screen.getByText("old.txt")).toBeTruthy();
    fireEvent.click(send());
    pasteFile("new.txt");
    remount();
    fireEvent.keyDown(textbox(), { key: "Enter" });
    expect(mocks.sendMessage).toHaveBeenCalledOnce();
    await act(async () => first.resolve());
    expect(mocks.sendMessage).toHaveBeenLastCalledWith(channelId, {
      text: "Message with an attachment", attachments: ["old-file"],
    });
    expect(textbox().value).toBe("");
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
