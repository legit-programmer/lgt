import { isTauri } from "../api/client";

/** Open a web page in the person's own browser. A browser tab may block this after a request, so also offer a link. */
export async function openExternal(url: string): Promise<void> {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}
