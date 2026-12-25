import * as Dialog from "@radix-ui/react-dialog";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { isRemoteConnection, quitWorkspace } from "../api/client";
import { useUi, type CloseAction } from "../store/ui";
import { reportError, useWorkspace } from "../store/workspace";
import "./ClosePrompt.css";

/*
 * Handles the window's close request (the title bar's X, Alt+F4, the taskbar).
 * The workspace daemon outlives this window, so closing can either keep it
 * running in the background or stop it too. Settings → Window stores a
 * remembered choice; "ask" shows this prompt. A paired remote workspace isn't
 * this computer's to stop, so the window just closes.
 *
 * The sidebar's Quit button stops the workspace. It asks first, with QuitPrompt,
 * only while agents are working.
 */

type Choice = Exclude<CloseAction, "ask">;

async function closeWith(choice: Choice) {
  if (choice === "quit") {
    await quitWorkspace();
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("quit_client");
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
      setBusy(false);
      onOpenChange(false);
    }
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
        if (isRemoteConnection() || action === "background") void closeWith("background").catch(reportError);
        else if (action === "quit") void closeWith("quit").catch(reportError);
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
      setBusy(false);
      setOpen(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fv-dialog-overlay" />
        <Dialog.Content className="fv-dialog fv-glass close-prompt">
          <Dialog.Title className="fv-dialog-title">Close Lgt?</Dialog.Title>
          <Dialog.Description className="fv-dialog-desc">
            The workspace can keep running after the window closes, so agents finish their work. Open Lgt again to pick up
            where you left off.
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
