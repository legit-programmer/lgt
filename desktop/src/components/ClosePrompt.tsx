import * as Dialog from "@radix-ui/react-dialog";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { isRemoteConnection, quitWorkspace } from "../api/client";
import { useUi, type CloseAction } from "../store/ui";
import { reportError, useWorkspace } from "../store/workspace";
import "./ClosePrompt.css";

/*
 * Handles the window's close request (the title bar's X, Alt+F4, the taskbar).
 * Closing can either hide the window in the tray, where Lgt still tells the
 * person when an agent needs them, or stop the workspace too. Settings → Window
 * stores a remembered choice; "ask" shows this prompt. A paired remote workspace
 * isn't this computer's to stop, so there closing never asks.
 *
 * Quit, in the sidebar and the tray menu, stops the workspace. It asks first,
 * with QuitPrompt, only while agents are working.
 */

type Choice = Exclude<CloseAction, "ask">;

async function closeWith(choice: Choice) {
  if (choice === "quit") {
    await quitWorkspace();
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  // A window that never opened its workspace has nothing to tell from the tray.
  await invoke(useWorkspace.getState().ready ? "close_to_tray" : "quit_client");
}

/** The agents whose work quitting would cut off. A paired workspace keeps running on its own computer. */
export function useWorkCutOff(): string[] {
  const agents = useWorkspace((s) => s.agents);
  const statuses = useWorkspace((s) => s.statuses);
  if (isRemoteConnection()) return [];
  return Object.values(statuses).filter((status) => status.active_runs?.length)
    .map((status) => agents[status.agent_id]?.handle ?? "an agent");
}

/** Asks before quitting cuts off the work of the named agents. */
export function QuitPrompt({ open, onOpenChange, working }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  working: string[];
}) {
  const [busy, setBusy] = useState(false);
  const hasEverything = useWorkspace((s) => !!s.everything?.channel_id);
  const choose = async (choice: Choice) => {
    setBusy(true);
    try {
      await closeWith(choice);
    } catch (error) {
      reportError(error);
    }
    // The page lives on in the tray, so the prompt must be gone when the window returns.
    setBusy(false);
    onOpenChange(false);
  };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fv-dialog-overlay" />
        <Dialog.Content className="fv-dialog fv-glass">
          <Dialog.Title className="fv-dialog-title">
            {working.length ? `Quit while ${working.length === 1 ? `${working[0]} is` : `${working.length} agents are`} working?` : "Quit Lgt?"}
          </Dialog.Title>
          <Dialog.Description className="fv-dialog-desc">
            Quitting cuts that work off.{hasEverything ? " When you open Lgt again, Everything asks whether to pick up the tasks it handed out." : ""}
            {" "}You can also let it finish in the background.
          </Dialog.Description>
          <div className="fv-dialog-actions">
            <Dialog.Close asChild><button type="button" className="fv-btn fv-btn--ghost" disabled={busy}>Cancel</button></Dialog.Close>
            <button type="button" className="fv-btn fv-btn--danger" disabled={busy} onClick={() => void choose("quit")}>
              Quit and stop agents
            </button>
            <button type="button" className="fv-btn fv-btn--primary" disabled={busy} onClick={() => void choose("background")}>
              Keep running in background
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ClosePromptHost() {
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const setCloseAction = useUi((s) => s.setCloseAction);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().onCloseRequested((event) => {
        // Always decide here; the window never closes on its own.
        event.preventDefault();
        const action = useUi.getState().closeAction;
        if (action === "quit") void closeWith("quit").catch(reportError);
        else if (isRemoteConnection() || action === "background") void closeWith("background").catch(reportError);
        else {
          setRemember(false);
          setOpen(true);
        }
      }),
    ).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }, reportError);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const choose = async (choice: Choice) => {
    if (remember) setCloseAction(choice);
    setBusy(true);
    try {
      await closeWith(choice);
    } catch (error) {
      reportError(error);
    }
    setBusy(false);
    setOpen(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fv-dialog-overlay" />
        <Dialog.Content className="fv-dialog fv-glass close-prompt">
          <Dialog.Title className="fv-dialog-title">Close Lgt?</Dialog.Title>
          <Dialog.Description className="fv-dialog-desc">
            Lgt can stay in the system tray, so agents finish their work and you still hear when one needs you. Click its
            icon there to open the window again.
          </Dialog.Description>
          <button type="button" role="checkbox" aria-checked={remember} className="close-prompt-remember"
            disabled={busy} onClick={() => setRemember((value) => !value)}>
            <span className="fv-check" data-checked={remember}>{remember ? <Check /> : null}</span>
            Remember my choice
          </button>
          <span className="fv-hint">You can change it later in Settings → Window.</span>
          <div className="fv-dialog-actions">
            <Dialog.Close asChild><button type="button" className="fv-btn fv-btn--ghost" disabled={busy}>Cancel</button></Dialog.Close>
            <button type="button" className="fv-btn fv-btn--danger" disabled={busy} onClick={() => void choose("quit")}>
              Quit and stop agents
            </button>
            <button type="button" className="fv-btn fv-btn--primary" disabled={busy} onClick={() => void choose("background")}>
              Keep running in background
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
