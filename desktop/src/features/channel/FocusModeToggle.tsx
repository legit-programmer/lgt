import * as Tooltip from "@radix-ui/react-tooltip";
import { Focus } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { Channel } from "../../api/types";
import { reportError } from "../../store/workspace";

export function FocusModeToggle({ channel }: { channel: Channel }) {
  const [saving, setSaving] = useState(false);
  const toggle = async () => {
    setSaving(true);
    try {
      await api.setFocusMode(channel.channel_id, !channel.focus_mode);
    } catch (error) {
      reportError(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button className={`fv-btn fv-btn--sm${channel.focus_mode ? " fv-btn--primary" : ""}`}
          aria-label="Focus mode" aria-pressed={channel.focus_mode} disabled={saving}
          onClick={() => void toggle()}>
          <Focus /><span className="topbar-label">Focus {channel.focus_mode ? "on" : "off"}</span>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="fv-tooltip fv-glass fv-mode-help" sideOffset={6} collisionPadding={8}>
          <strong>Focus on</strong> streams progress and tools into a thread and resumes the session when possible.
          <br /><strong>Focus off</strong> shows the final reply and tool count. Each turn starts fresh from channel history.
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
