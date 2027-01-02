import * as Dialog from "@radix-ui/react-dialog";
import { Pause, Play, Repeat, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { EverythingSchedule, EverythingScheduleChange } from "../../api/types";
import { comingTime, repeats } from "../../lib/everything";
import { relativeTime } from "../../lib/format";
import { useNow } from "../../lib/useNow";
import { useUi } from "../../store/ui";
import { reportError } from "../../store/workspace";

/** What Everything does again and again, with Pause and Delete. New work and other changes are asked for in the chat. */
export function RepeatingWork({ schedules }: { schedules: EverythingSchedule[] }) {
  const [deleting, setDeleting] = useState<EverythingSchedule | null>(null);
  return (
    <>
      <p className="fv-hint">
        {schedules.length ? "To change what it does or when, tell Everything in the chat."
          : "Ask in the chat, such as “every weekday at 9, tell me what needs me”, and it shows up here."}
        {" "}It runs while Lgt is open. A time missed meanwhile is made up once.
      </p>
      {schedules.length ? (
        <ul className="everything-channels everything-schedules">
          {schedules.map((schedule) => <Row key={schedule.schedule_id} schedule={schedule} onDelete={() => setDeleting(schedule)} />)}
        </ul>
      ) : null}
      {deleting ? <DeletePrompt schedule={deleting} onClose={() => setDeleting(null)} /> : null}
    </>
  );
}

function Row({ schedule, onDelete }: { schedule: EverythingSchedule; onDelete: () => void }) {
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const { title, prompt, paused, next_at: next, last_at: last } = schedule;
  const toggle = async () => {
    setBusy(true);
    try {
      await api.pauseSchedule(schedule.schedule_id, !paused);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="everything-channel everything-schedule" aria-label={title}>
      <div className="everything-channel-head">
        <strong className="everything-schedule-title">{title}</strong>
        <button className="fv-icon-btn fv-icon-btn--sm" disabled={busy} title={paused ? "Resume" : "Pause"}
          aria-label={`${paused ? "Resume" : "Pause"} ${title}`} onClick={toggle}>{paused ? <Play /> : <Pause />}</button>
        <button className="fv-icon-btn fv-icon-btn--sm" disabled={busy} title="Delete" aria-label={`Delete ${title}`} onClick={onDelete}><Trash2 /></button>
      </div>
      <p className="everything-schedule-prompt">{prompt}</p>
      <span className="fv-meta">
        {repeats(schedule)} · {paused ? "Paused" : next && Date.parse(next) > now ? `next ${comingTime(next, now)}` : "starting"}
        {last ? ` · last ran ${relativeTime(last, now)}` : ""}
      </span>
    </li>
  );
}

function DeletePrompt({ schedule, onClose }: { schedule: EverythingSchedule; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.deleteSchedule(schedule.schedule_id);
      onClose();
    } catch (error) {
      reportError(error);
      setBusy(false);
    }
  };
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fv-dialog-overlay" />
        <Dialog.Content className="fv-dialog fv-glass">
          <Dialog.Title className="fv-dialog-title">Delete “{schedule.title}”?</Dialog.Title>
          <Dialog.Description className="fv-dialog-desc">Everything stops doing this. What it already told you stays in the chat. Pause it instead to keep it for later.</Dialog.Description>
          <div className="fv-dialog-actions">
            <button className="fv-btn fv-btn--ghost" disabled={busy} onClick={onClose}>Cancel</button>
            <button className="fv-btn fv-btn--danger" disabled={busy} onClick={remove}>{busy ? "Deleting…" : "Delete"}</button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const CHANGED = { added: "", changed: "Changed: ", paused: "Paused: ", resumed: "Resumed: ", removed: "Removed: " };

/** Under a reply that saved, changed or removed repeating work: exactly what was saved, with the list one press away. */
export function ScheduleNotes({ changes }: { changes: EverythingScheduleChange[] }) {
  const setDetailOpen = useUi((s) => s.setDetailOpen);
  return (
    <div className="chat-schedules">
      {changes.map((item, index) => (
        <button key={index} type="button" className="chat-schedule" title="Show repeating work" onClick={() => setDetailOpen(true)}>
          <Repeat aria-hidden="true" /> <span>{CHANGED[item.change]}{item.title} · {repeats(item)}</span>
        </button>
      ))}
    </div>
  );
}
