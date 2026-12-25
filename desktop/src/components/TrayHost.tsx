import { useEffect, useRef, useState } from "react";
import { quitWorkspace } from "../api/client";
import { isWatching, waitingQuestions } from "../lib/attention";
import { useUi } from "../store/ui";
import { reportError, useWorkspace } from "../store/workspace";
import { QuitPrompt, useWorkCutOff } from "./ClosePrompt";

/*
 * Keeps the desktop shell's tray icon (src-tauri/src/tray.rs) in step with the
 * workspace, and notifies when an agent starts to need the person. The server
 * decides which agents do (`question` in their status); this only passes it on.
 *
 * It keeps running while the window is hidden in the tray.
 */

let core: Promise<typeof import("@tauri-apps/api/core")> | undefined;

/** Calls share one import, so the shell gets them in the order they were made. */
async function call(command: string, args?: Record<string, unknown>) {
  await (await (core ??= import("@tauri-apps/api/core"))).invoke(command, args);
}

export function TrayHost() {
  const ready = useWorkspace((s) => s.ready);
  const statuses = useWorkspace((s) => s.statuses);
  const agents = useWorkspace((s) => s.agents);
  const channels = useWorkspace((s) => s.channels);
  const cutOff = useWorkCutOff();
  const [askingToQuit, setAskingToQuit] = useState(false);

  const waiting = waitingQuestions(statuses, agents, channels);
  const status = JSON.stringify({
    waiting: waiting.map(({ label, target }) => ({ label, target })),
    working: Object.values(statuses).filter((item) => item.state === "working").length,
  });
  useEffect(() => {
    void call("update_tray", { status: JSON.parse(status) }).catch(reportError);
  }, [status]);

  // What already waited when the window opened is in the sidebar and the tray, and isn't news.
  const announced = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ready) return;
    const fresh = waiting.filter((question) => !announced.current?.has(question.id));
    const first = announced.current === null;
    announced.current ??= new Set();
    for (const question of fresh) announced.current.add(question.id);
    if (first || isWatching() || !useUi.getState().notifyNeedsYou) return;
    for (const { label, text, target } of fresh) {
      void call("notify", { notification: { title: label, body: text, target } }).catch(reportError);
    }
  });

  const quit = useRef<() => Promise<void>>(undefined);
  quit.current = async () => {
    if (cutOff.length) {
      setAskingToQuit(true);
      await call("show_window");
      return;
    }
    try {
      await quitWorkspace();
    } catch (error) {
      // The window may be hidden, and the error is shown in it.
      await call("show_window");
      throw error;
    }
  };

  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    void import("@tauri-apps/api/event").then(({ listen }) => Promise.all([
      listen<{ channelId: string; seq: number }>("tray-open", ({ payload }) =>
        useUi.getState().openChannel(payload.channelId, payload.seq)),
      listen("tray-quit", () => void quit.current?.().catch(reportError)),
    ])).then((listeners) => {
      if (disposed) listeners.forEach((stop) => stop());
      else stops.push(...listeners);
    }, reportError);
    return () => {
      disposed = true;
      stops.forEach((stop) => stop());
    };
  }, []);

  return <QuitPrompt open={askingToQuit} onOpenChange={setAskingToQuit} working={cutOff} />;
}
