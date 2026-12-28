import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUp, AtSign, Ban, Check, ChevronDown, FileText, Loader2, Paperclip, Slash, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { create } from "zustand";
import { api } from "../../api/client";
import type { Agent, ArtefactAttachment, ArtefactSource, Attachment, Command, SkillEntry } from "../../api/types";
import { AgentAvatar } from "../../components/Avatar";
import { bytes } from "../../lib/format";
import { reportError, useWorkspace } from "../../store/workspace";
import { EverythingMark } from "../../components/EverythingMark";
import { ReplyQuoteView, type ReplyDraft } from "./ReplyQuote";
import { SkillDialog } from "./SkillDialog";
import { harnessTitle } from "../../lib/agents";
import { ProviderLogo } from "../../components/ProviderLogo";

interface Pending {
  localId: number;
  file: File;
  preview: string | null;
  attachment: Attachment | null;
  error: string | null;
}

interface ComposerProps {
  channelId: string;
  label: string;
  members: Agent[];
  allowMentions: boolean;
  disabled?: boolean;
  reply: ReplyDraft | null;
  replyLoading: boolean;
  displayName: string;
  onClearReply: () => void;
  skillRevision?: string;
  /** Everything's one-line composer: text and files only, since skills and recipients don't apply there. */
  simple?: boolean;
}

interface Suggestion {
  key: string;
  label: string;
  detail: string;
  insert: string;
  agent?: Agent;
  skill?: SkillEntry;
  everything?: boolean;
}

interface Draft {
  text: string;
  skill: SkillEntry | null;
  agentId: string | null;
  sendOnceTo: Pick<Agent, "agent_id" | "handle"> | null;
}

interface ComposerState {
  draft: Draft;
  sending: ReadonlySet<number> | null;
  capturing: boolean;
  artefacts: ArtefactAttachment[];
  files: Pending[];
}

// Keep draft uploads and send state alive across conversation switches.
const emptyDraft: Draft = { text: "", skill: null, agentId: null, sendOnceTo: null };
const emptyComposer: ComposerState = { draft: emptyDraft, sending: null, capturing: false, artefacts: [], files: [] };
const useComposers = create(() => new Map<string, ComposerState>());
const getComposer = (channelId: string) => useComposers.getState().get(channelId) ?? emptyComposer;

function updateComposer(channelId: string, patch: Partial<ComposerState>) {
  const next = new Map(useComposers.getState());
  next.set(channelId, { ...getComposer(channelId), ...patch });
  useComposers.setState(next, true);
}

export function useCaptureState(channelId: string) {
  return useComposers((composers) => {
    const { capturing, sending } = composers.get(channelId) ?? emptyComposer;
    return capturing ? "capturing" : sending ? "sending" : "ready";
  });
}

export async function addArtefactToDraft(channelId: string, source: ArtefactSource) {
  const { capturing, sending } = getComposer(channelId);
  if (capturing || sending) return false;
  updateComposer(channelId, { capturing: true });
  try {
    const attachment = await api.attachArtefact(channelId, source);
    updateComposer(channelId, { artefacts: [...getComposer(channelId).artefacts, attachment] });
    return true;
  } finally {
    updateComposer(channelId, { capturing: false });
  }
}

function removeArtefacts(channelId: string, ids: Set<string>) {
  updateComposer(channelId, { artefacts: getComposer(channelId).artefacts.filter((file) => !ids.has(file.attachment_id)) });
}

function removeFiles(channelId: string, ids: ReadonlySet<number>) {
  const { files } = getComposer(channelId);
  for (const file of files) {
    if (ids.has(file.localId) && file.preview) URL.revokeObjectURL(file.preview);
  }
  updateComposer(channelId, { files: files.filter((file) => !ids.has(file.localId)) });
}

let localIds = 0;

export function Composer({ channelId, label, members, allowMentions, disabled, reply, replyLoading, displayName, onClearReply, skillRevision, simple = false }: ComposerProps) {
  const { draft, sending, capturing, artefacts, files } = useComposers((composers) => composers.get(channelId) ?? emptyComposer);
  const { text, skill: selectedSkill, agentId: selectedAgent, sendOnceTo } = draft;
  // Everything's alias works in every other conversation, DMs included.
  const alias = useWorkspace((s) => (s.everything?.channel_id && s.everything.channel_id !== channelId ? s.everything.alias : null));
  const [caret, setCaret] = useState(0);
  const [highlight, setHighlight] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [choosingAgent, setChoosingAgent] = useState(false);
  const inputId = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const suggestionList = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const latestReply = useRef({ reply, replyLoading });
  latestReply.current = { reply, replyLoading };
  const commands = useQuery({ queryKey: ["commands"], queryFn: api.commands, staleTime: Infinity });
  const skills = useQuery({ queryKey: ["channel-skills", channelId, skillRevision],
    queryFn: () => api.channelSkills(channelId), enabled: !simple && (text.startsWith("/") || selectedSkill !== null),
    staleTime: 0, retry: false });
  const currentSkill = skills.data?.skills.find((skill) => skill.skill_id === selectedSkill?.skill_id) ?? selectedSkill;
  useEffect(() => { if (reply) area.current?.focus(); }, [reply]);

  const editDraft = (patch: Partial<Draft>) => {
    updateComposer(channelId, { draft: { ...getComposer(channelId).draft, ...patch } });
  };

  // Grow with the text up to a cap.
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    let width = element.clientWidth;
    const resize = () => {
      element.style.height = "auto";
      element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      resize();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (dismissed) return [];
    const before = text.slice(0, caret);
    const command = /^\/(\S*)$/.exec(before);
    if (command) {
      const installed = (skills.data?.skills ?? []).filter((skill) => command[1] === "list" ||
        skill.name.toLowerCase().startsWith(command[1].toLowerCase()) || `${skill.harness}:${skill.name}`.startsWith(command[1]));
      return [...(command[1] === "list" ? [] : commands.data ?? [])
        .filter((c: Command) => c.name.slice(1).startsWith(command[1]) && (!simple || c.name === "/new"))
        .map((c) => ({ key: c.name, label: c.usage, detail: c.description, insert: `${c.name} ` })),
        ...installed.map((skill) => ({ key: skill.skill_id, label: `/${skill.name}`, skill,
          detail: `${harnessTitle(skill.harness)} · ${skill.plugin_id ?? skill.scope} · ${skill.status === "ready"
            ? `run with ${skill.agents.find((agent) => agent.agent_id === skill.default_agent_id)?.handle}`
            : skill.status === "choose_agent" ? "choose an agent" : skill.reason}`,
          insert: `/${skill.name} ` }))];
    }
    const mention = allowMentions || alias ? /(?:^|\s)@([\w.:-]*)$/.exec(before) : null;
    if (mention) {
      const query = mention[1].toLowerCase();
      return [
        ...(allowMentions ? members : [])
          .filter((agent) => agent.handle.toLowerCase().startsWith(query))
          .map((agent) => ({ key: agent.agent_id, label: `@${agent.handle}`, detail: agent.description, insert: `@${agent.handle} `, agent })),
        ...(alias?.toLowerCase().startsWith(query)
          ? [{ key: "everything", label: `@${alias}`, detail: "Sends this message to Everything, which replies there", insert: `@${alias} `, everything: true }]
          : []),
      ];
    }
    return [];
  }, [text, caret, commands.data, skills.data, members, allowMentions, alias, simple, dismissed]);

  useEffect(() => setHighlight(0), [suggestions.length]);
  useEffect(() => {
    suggestionList.current?.querySelector<HTMLElement>('[data-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [highlight, suggestions.length]);

  const applySuggestion = (suggestion: Suggestion) => {
    setChoosingAgent(!!suggestion.skill && suggestion.skill.status !== "ready");
    setDismissed(true);
    const before = text.slice(0, caret);
    const after = text.slice(caret);
    const start = suggestion.insert.startsWith("/") ? 0 : before.lastIndexOf("@");
    const next = before.slice(0, start) + suggestion.insert + after;
    editDraft({ text: next, skill: suggestion.skill ?? null, agentId: null });
    const position = start + suggestion.insert.length;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(position, position);
      setCaret(position);
    });
  };

  const upload = (list: FileList | File[]) => {
    const added: Pending[] = Array.from(list).map((file) => ({
      localId: ++localIds,
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      attachment: null,
      error: null,
    }));
    updateComposer(channelId, { files: [...getComposer(channelId).files, ...added] });
    for (const pending of added) {
      api.uploadAttachment(channelId, pending.file)
        .then((attachment) => {
          const { files } = getComposer(channelId);
          if (!files.some((file) => file.localId === pending.localId)) {
            // The upload was discarded before the server returned its ID.
            void api.deleteAttachment(attachment.attachment_id).catch(() => undefined);
            return;
          }
          updateComposer(channelId, { files: files.map((file) => file.localId === pending.localId ? { ...file, attachment } : file) });
        }, (error: Error) => {
          const { files } = getComposer(channelId);
          updateComposer(channelId, { files: files.map((file) => file.localId === pending.localId ? { ...file, error: error.message } : file) });
        });
    }
  };

  const removeFile = (localId: number) => {
    const { files, sending } = getComposer(channelId);
    const file = files.find((file) => file.localId === localId);
    if (!file || (file.attachment && sending?.has(localId))) return;
    removeFiles(channelId, new Set([localId]));
    if (file.attachment) void api.deleteAttachment(file.attachment.attachment_id).catch(() => undefined);
  };

  const uploading = files.some((f) => !f.attachment && !f.error);
  const attachmentIds = [...files.flatMap((f) => f.attachment ? [f.attachment.attachment_id] : []),
    ...artefacts.map((file) => file.attachment_id)];
  const executor = selectedAgent ?? currentSkill?.default_agent_id;
  const skillBlocked = currentSkill && (skills.isLoading || skills.isError ||
    !skills.data?.skills.some((skill) => skill.skill_id === currentSkill.skill_id) ||
    !executor || !currentSkill.eligible_agent_ids.includes(executor));
  const eligibleMembers = members.filter((agent) => !agent.retired_at);
  const recipient = eligibleMembers.find((agent) => agent.agent_id === sendOnceTo?.agent_id);
  const isCommand = !!currentSkill || text.trimStart().startsWith("/");
  const recipientError = sendOnceTo && (!recipient ? "This recipient is no longer available. Choose another member or use channel routing."
    : isCommand ? "Clear the one-time recipient to send a command." : null);
  const canSend = !disabled && !sending && !capturing && !uploading && !replyLoading && !skillBlocked
    && !recipientError && (text.trim().length > 0 || attachmentIds.length > 0);

  const send = async () => {
    if (!canSend || getComposer(channelId).sending || getComposer(channelId).capturing) return;
    let submittedDraft = draft;
    const submittedFiles = new Set(files.map((file) => file.localId));
    updateComposer(channelId, { sending: submittedFiles });
    try {
      let skill = currentSkill;
      const match = /^\/(\S+)(?:\s([\s\S]*))?$/.exec(text);
      if (!simple && !skill && match && !["new", "cwd", "cancel", "list"].includes(match[1])) {
        const fresh = await skills.refetch();
        const matches = fresh.data?.skills.filter((entry) => [entry.name, `${entry.harness}:${entry.name}`].includes(match[1])) ?? [];
        if (matches.length !== 1) throw new Error("Skill is unavailable or ambiguous. Select its installation from /list.");
        skill = matches[0];
        if (getComposer(channelId).draft === submittedDraft) {
          submittedDraft = { ...submittedDraft, skill, agentId: null };
          updateComposer(channelId, { draft: submittedDraft });
          if (!skill.default_agent_id) setChoosingAgent(true);
        }
        if (!skill.default_agent_id) return;
      }
      const metadata = { attachments: attachmentIds,
        ...(reply ? { reply_to_seq: reply.reply_to_seq, reply_selection: reply.reply_selection } : {}) };
      if (skill) {
        await api.invokeSkill(channelId, { skill_id: skill.skill_id,
          agent_id: selectedAgent ?? skill.default_agent_id ?? undefined, arguments: match?.[2] ?? "", ...metadata });
      } else await api.sendMessage(channelId, { text, ...metadata,
        ...(sendOnceTo ? { send_once_to: sendOnceTo.agent_id } : {}) });
      if (submittedFiles.size) removeFiles(channelId, submittedFiles);
      if (artefacts.length) removeArtefacts(channelId, new Set(attachmentIds));
      // A draft object identifies the edit that was submitted, even across a remount.
      const latestDraft = getComposer(channelId).draft;
      if (latestDraft === submittedDraft) updateComposer(channelId, { draft: emptyDraft });
      else if (sendOnceTo && latestDraft.sendOnceTo === sendOnceTo) editDraft({ sendOnceTo: null });
      if (reply && latestReply.current.reply === reply && !latestReply.current.replyLoading) onClearReply();
    } catch (error) {
      reportError(error);
      if (currentSkill) {
        await skills.refetch();
        if (getComposer(channelId).draft === submittedDraft) setChoosingAgent(true);
      }
    } finally {
      updateComposer(channelId, { sending: null });
      area.current?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((h) => (h + step + suggestions.length) % suggestions.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        applySuggestion(suggestions[highlight]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(true);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
    if (event.key === "Escape" && (reply || replyLoading)) {
      event.preventDefault();
      onClearReply();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files);
    if (pasted.length) {
      event.preventDefault();
      upload(pasted);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length) upload(event.dataTransfer.files);
  };

  const insert = (value: string) => {
    const element = area.current;
    const position = element?.selectionStart ?? text.length;
    const needsSpace = value === "@" && position > 0 && !/\s$/.test(text.slice(0, position));
    const piece = needsSpace ? ` ${value}` : value;
    const next = value === "/" ? `/${text}` : text.slice(0, position) + piece + text.slice(position);
    editDraft({ text: next });
    const cursor = value === "/" ? 1 : position + piece.length;
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(cursor, cursor);
      setCaret(cursor);
    });
  };

  return (
    <div className={`composer${simple ? " composer--simple" : ""}${dragging ? " is-dragging" : ""}`}
      onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)} onDrop={onDrop}>
      <div className="composer-heading">
        <label className="composer-destination fv-label" htmlFor={inputId} title={label}>{label}</label>
        {allowMentions && (!isCommand || sendOnceTo) && (eligibleMembers.length > 0 || sendOnceTo) ? (
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="fv-btn fv-btn--ghost fv-btn--sm composer-recipient" disabled={disabled || !!sending}>
                <span>Send once to{sendOnceTo ? ` @${recipient?.handle ?? sendOnceTo.handle}` : ""}</span>
                <ChevronDown aria-hidden="true" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="fv-menu fv-glass composer-recipient-menu" side="top" align="end" sideOffset={6}>
                <DropdownMenu.Label className="fv-menu-label fv-label">Send once to</DropdownMenu.Label>
                <DropdownMenu.RadioGroup value={sendOnceTo?.agent_id ?? ""} onValueChange={(id) => {
                  const agent = eligibleMembers.find((member) => member.agent_id === id);
                  editDraft({ sendOnceTo: agent ? { agent_id: agent.agent_id, handle: agent.handle } : null });
                }}>
                  <DropdownMenu.RadioItem className="fv-menu-item" value="">
                    <span className="composer-recipient-name">Use channel routing</span>
                    <DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                  {eligibleMembers.map((agent) => (
                    <DropdownMenu.RadioItem key={agent.agent_id} className="fv-menu-item" value={agent.agent_id} disabled={isCommand}>
                      <AgentAvatar agent={agent} /><span className="composer-recipient-name">@{agent.handle}</span>
                      <DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        ) : null}
      </div>
      {recipientError ? <p className="fv-error-text composer-recipient-error" role="status">{recipientError}</p> : null}
      {reply || replyLoading ? (
        <div className="composer-reply" aria-busy={replyLoading}>
          {replyLoading ? <span className="fv-meta">Loading reply quote…</span> : reply ? <ReplyQuoteView quote={reply.quote} displayName={displayName} /> : null}
          <button className="fv-icon-btn fv-icon-btn--sm" aria-label="Remove reply" onClick={onClearReply}><X /></button>
        </div>
      ) : null}
      {suggestions.length ? (
        <div ref={suggestionList} className="composer-suggest fv-glass fv-menu" role="listbox">
          {suggestions.map((suggestion, index) => (
            <button key={suggestion.key} role="option" aria-selected={index === highlight}
              className="fv-menu-item" data-selected={index === highlight}
              title={suggestion.skill?.description ?? suggestion.detail}
              onMouseDown={(event) => { event.preventDefault(); applySuggestion(suggestion); }}>
              {suggestion.agent ? <AgentAvatar agent={suggestion.agent} /> : suggestion.everything ? <EverythingMark /> : suggestion.skill ? <ProviderLogo harness={suggestion.skill.harness} /> : <Slash />}
              <span className="fv-mono">{suggestion.label}</span>
              <span className="fv-meta composer-suggest-detail">{suggestion.detail}</span>
              {suggestion.skill ? <span className={`fv-chip ${suggestion.skill.status === "ready" ? "fv-chip--success"
                : suggestion.skill.status === "unavailable" ? "fv-chip--failed" : ""}`}>
                {suggestion.skill.status === "ready" ? <Check /> : suggestion.skill.status === "unavailable" ? <Ban /> : <ArrowRight />}
                {suggestion.skill.status === "ready" ? "Ready" : suggestion.skill.status === "unavailable" ? "Unavailable" : "Choose"}
              </span> : null}
            </button>
          ))}
        </div>
      ) : null}
      {text.startsWith("/") && skills.isFetching ? <span className="fv-meta"><Loader2 size={12} className="spin" /> Discovering skills…</span> : null}
      {text.startsWith("/") && skills.error ? <span className="fv-error-text">{skills.error.message}</span> : null}
      {text.startsWith("/") && skills.data?.errors.length ? <div className="fv-meta" role="status">
        {skills.data.errors.map((error, index) => <div key={index}>{harnessTitle(error.harness)}: {error.message}</div>)}
      </div> : null}
      {currentSkill ? <div className="composer-skill fv-meta">
        <ProviderLogo harness={currentSkill.harness} /><span>/{currentSkill.name} · {executor
          ? `run with ${currentSkill.agents.find((agent) => agent.agent_id === executor)?.handle ?? "selected agent"}`
          : "requires a compatible agent"}</span>
        <button className="fv-btn fv-btn--ghost fv-btn--sm" onClick={() => setChoosingAgent(true)}>Choose agent or backend</button>
        <button className="fv-icon-btn fv-icon-btn--sm" aria-label="Clear skill selection"
          onClick={() => editDraft({ text: "", skill: null, agentId: null })}><X /></button>
      </div> : null}
      {currentSkill && skills.data && !skills.data.skills.some((skill) => skill.skill_id === currentSkill.skill_id)
        ? <p className="fv-error-text">This installation is no longer available. Select another skill from /list.</p> : null}
      {choosingAgent && currentSkill ? <SkillDialog skill={currentSkill} channelId={channelId}
        kind={skills.data?.kind ?? (allowMentions ? "channel" : "dm")} onClose={() => setChoosingAgent(false)}
        onRefresh={() => skills.refetch()} onChoose={(agentId) => { editDraft({ agentId }); setChoosingAgent(false); }} /> : null}
      {files.length || artefacts.length ? (
        <div className="composer-files">
          {files.map((pending) => (
            <span key={pending.localId} className={`fv-attachment composer-file${pending.error ? " is-error" : ""}`}
              title={pending.error ?? pending.file.name}>
              {pending.preview ? <img src={pending.preview} alt="" className="composer-thumb" /> : <FileText size={16} />}
              <span className="fv-attachment-name">{pending.file.name}</span>
              <span className="fv-meta">
                {pending.error ? "failed" : pending.attachment ? bytes(pending.file.size) : <Loader2 size={12} className="spin" />}
              </span>
              <button className="fv-icon-btn fv-icon-btn--sm" aria-label={`Remove ${pending.file.name}`}
                disabled={!!pending.attachment && sending?.has(pending.localId)} onClick={() => removeFile(pending.localId)}>
                <X />
              </button>
            </span>
          ))}
          {artefacts.map(({ attachment_id, filename, source, size_bytes }) => (
            <span key={attachment_id} className="fv-attachment composer-artefact">
              <FileText size={16} />
              <span className="artefact-version">
                <span>{source.path}</span>
                <span className="fv-meta">Revision {source.revision}</span>
              </span>
              <span className="fv-meta">{bytes(size_bytes)}</span>
              <button className="fv-icon-btn remove-artefact" aria-label={`Remove ${filename}`} disabled={sending !== null}
                onClick={() => {
                  if (getComposer(channelId).sending) return;
                  removeArtefacts(channelId, new Set([attachment_id]));
                  void api.deleteAttachment(attachment_id).catch(() => undefined);
                }}><X /></button>
            </span>
          ))}
        </div>
      ) : null}
      <textarea
        id={inputId}
        ref={area}
        className="composer-input"
        rows={1}
        value={text}
        placeholder={simple ? "Message" : "Write a message…"}
        disabled={disabled}
        onChange={(event) => {
          const value = event.target.value;
          if (selectedSkill && value.split(/\s/)[0] !== `/${selectedSkill.name}`) editDraft({ text: value, skill: null, agentId: null });
          else editDraft({ text: value });
          setCaret(event.target.selectionStart); setDismissed(false);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      <div className="composer-bar">
        {allowMentions || alias ? (
          <button className="fv-icon-btn" aria-label={allowMentions ? "Mention an agent" : `Mention @${alias}`} onClick={() => insert("@")}><AtSign /></button>
        ) : null}
        {simple ? null : <button className="fv-icon-btn" aria-label="Insert a command" onClick={() => insert("/")}><Slash /></button>}
        <button className="fv-icon-btn" aria-label="Attach files" onClick={() => picker.current?.click()}><Paperclip /></button>
        <input ref={picker} type="file" multiple hidden onChange={(event) => { if (event.target.files) upload(event.target.files); event.target.value = ""; }} />
        <span className="composer-hint fv-meta">Enter to send · Shift + Enter for a new line</span>
        <button className="fv-btn fv-btn--primary composer-send" onClick={send} disabled={!canSend} aria-label={simple ? "Send" : undefined}>
          <ArrowUp /> {simple ? null : "Send"}
        </button>
      </div>
    </div>
  );
}
