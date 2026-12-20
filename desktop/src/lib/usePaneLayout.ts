import { useUi } from "../store/ui";
import { useWorkspace } from "../store/workspace";
import { useCompactLayout, useNarrowLayout } from "./platform";

/** At tablet widths the two side panes take turns beside chat. Keep the user's
 * desktop preference intact while details temporarily displace navigation. */
export function usePaneLayout() {
  const compact = useCompactLayout();
  const narrow = useNarrowLayout();
  const view = useUi((s) => s.view);
  const channel = useWorkspace((s) => view.kind === "channel" ? s.channels[view.channelId] : undefined);
  const detail = useUi((s) => s.detailOpen && !!channel && (s.detailTab === "thread"
    || (!channel.archived_at && (channel.kind === "channel" || s.detailTab === "artefacts"))));
  const displaced = narrow && !compact && detail;
  const sidebarOpen = useUi((s) => s.sidebarOpen) && !displaced;
  const toggleSidebar = () => {
    const ui = useUi.getState();
    if (displaced) {
      ui.setDetailOpen(false);
      ui.setSidebarOpen(true);
    } else if (compact) {
      if (!sidebarOpen && detail) ui.setDetailOpen(false);
      ui.setSidebarOpen(!sidebarOpen);
    } else ui.toggleSidebar();
  };
  return { compact, narrow, sidebarOpen, toggleSidebar, detail };
}
