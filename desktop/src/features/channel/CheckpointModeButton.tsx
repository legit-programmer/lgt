import * as Popover from "@radix-ui/react-popover";
import { Bookmark } from "lucide-react";
import { useId, useState } from "react";
import { api } from "../../api/client";
import type { Channel } from "../../api/types";
import { useUi } from "../../store/ui";
import { reportError } from "../../store/workspace";

const choices = [
  ["deferred", "Deferred", "Skip new summaries. Fresh sessions replay retained history, using any existing checkpoint. Agents keep the most context, but each fresh start costs more tokens."],
  ["cli", "Automatic summaries", "When history grows long, use an extra model call after a completed run. Fresh sessions get a summary plus recent messages. Each fresh start costs fewer tokens, but older details are condensed."],
] as const;

export function CheckpointModeButton({ channel }: { channel: Channel }) {
  const group = useId();
  const [saving, setSaving] = useState(false);
  const navigate = useUi((s) => s.navigate);
  async function select(mode: Channel["checkpoint_mode"]) {
    setSaving(true);
    try {
      await api.setCheckpointMode(channel.channel_id, mode);
    } catch (error) {
      reportError(error);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button className="fv-icon-btn" aria-label="Checkpoint mode" title="Checkpoint mode"><Bookmark /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Checkpoint mode" className="fv-menu fv-glass fv-mode-help" align="end" sideOffset={6} collisionPadding={8}>
          <fieldset disabled={saving} className="fv-checkpoint-options">
            <legend>Checkpoint mode</legend>
            {choices.map(([mode, label, detail]) => (
              <label key={mode} className="fv-menu-item">
                <input type="radio" name={group} checked={channel.checkpoint_mode === mode} onChange={() => void select(mode)} />
                <span><strong>{label}</strong><small>{detail}</small></span>
              </label>
            ))}
          </fieldset>
          <Popover.Close asChild>
            <button type="button" className="fv-btn fv-btn--ghost fv-btn--sm fv-checkpoint-settings"
              onClick={() => navigate({ kind: "settings", section: "checkpoints" })}>
              Choose the summary model…
            </button>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
