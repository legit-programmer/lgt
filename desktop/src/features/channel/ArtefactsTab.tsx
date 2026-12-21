import * as Dialog from "@radix-ui/react-dialog";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileCode, FileText, Paperclip, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, ApiError, assetUrl } from "../../api/client";
import type { Artefact, ChannelSummary } from "../../api/types";
import { Markdown } from "../../components/Markdown";
import { bytes, relativeTime } from "../../lib/format";
import { useUi } from "../../store/ui";
import { reportError, useWorkspace } from "../../store/workspace";
import { addArtefactToDraft, useCaptureState } from "./Composer";

const PdfArtefact = lazy(() => import("./PdfArtefact"));
const noHandles = new Set<string>();
const noAgents = {};
type MutationKind = "rename" | "delete";

export function ArtefactsTab({ channel, onAttached }: { channel: ChannelSummary; onAttached?: () => void }) {
  const revision = useWorkspace((s) => s.artefactRevision);
  const selection = useUi((s) => s.selectedArtefact);
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState<{ kind: MutationKind; target: Artefact; selection: NonNullable<typeof selection> } | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [captureError, setCaptureError] = useState<{ selection: typeof selection; message: string; stale: boolean } | null>(null);
  const captureState = useCaptureState(channel.channel_id);
  const now = Date.now();
  const files = useQuery({
    queryKey: ["artefacts", channel.channel_id, channel.cwd, revision],
    queryFn: () => api.artefacts(channel.channel_id),
    refetchInterval: 3000,
  });
  const selectedPath = selection?.channelId === channel.channel_id && selection.cwd === channel.cwd ? selection.path : null;
  const selected = files.data?.find((file) => file.path === selectedPath);
  const targetChanged = action !== null && (selection !== action.selection || selectedPath !== action.target.path
    || (files.isSuccess && selected?.revision !== action.target.revision));
  const confirmation = targetChanged ? null : action;
  const error = captureError?.selection === selection ? captureError : null;
  useEffect(() => {
    if (targetChanged) setAction(null);
  }, [targetChanged]);

  const newName = name.trim();
  const canSubmit = confirmation !== null && files.isSuccess && !saving
    && (confirmation.kind === "delete" || (newName !== "" && newName !== confirmation.target.name));
  const openAction = (kind: MutationKind) => {
    if (!selected || !selection) return;
    setName(selected.name);
    setAction({ kind, target: selected, selection });
  };
  const mutate = async () => {
    if (!canSubmit || !confirmation || useUi.getState().selectedArtefact !== confirmation.selection) return;
    const { kind, selection: { channelId }, target: { path } } = confirmation;
    setSaving(true);
    try {
      if (kind === "rename") await api.renameArtefact(channelId, path, newName);
      else await api.deleteArtefact(channelId, path);
      setAction(null);
      await files.refetch();
    } catch (error) { reportError(error); }
    finally { setSaving(false); }
  };
  const attach = async (displayedRevision: string) => {
    if (!selection || !selectedPath || useUi.getState().selectedArtefact !== selection) return;
    setCaptureError(null);
    try {
      if (await addArtefactToDraft(channel.channel_id, { path: selectedPath, revision: displayedRevision })) {
        const { selectedArtefact, detailOpen, detailTab, view } = useUi.getState();
        if (selectedArtefact === selection && detailOpen && detailTab === "artefacts"
            && view.kind === "channel" && view.channelId === channel.channel_id) onAttached?.();
      }
    } catch (failure) {
      const stale = failure instanceof ApiError && failure.code === "artefact_changed";
      setCaptureError({ selection, stale, message: failure instanceof Error ? failure.message : String(failure) });
    }
  };
  return <div className="artefacts">
    <div className="artefacts-toolbar">
      {selectedPath ? <button className="fv-icon-btn" aria-label="All artefacts" onClick={() => useUi.getState().clearArtefact()}><ArrowLeft /></button> : null}
      <span className="artefacts-title" title={selected?.path}>{selected?.name ?? "Channel artefacts"}</span>
      <button className="fv-icon-btn" aria-label="Refresh artefacts" onClick={() => {
        setCaptureError(null);
        setRefresh((n) => n + 1);
        void files.refetch();
      }}><RefreshCw /></button>
      {selected && files.isSuccess ? <>
        <button className="fv-icon-btn" aria-label="Rename artefact" disabled={saving} onClick={() => openAction("rename")}><Pencil /></button>
        <button className="fv-icon-btn" aria-label="Delete artefact" disabled={saving} onClick={() => openAction("delete")}><Trash2 /></button>
      </> : null}
    </div>
    {error ? <p className="artefact-notice" role="alert">{error.message}</p> : null}
    {files.isError ? <p className="artefact-notice" role="alert">{files.error.message}</p>
      : files.isPending ? <p className="artefact-notice" role="status">Loading artefacts…</p>
      : selected ? <ArtefactView key={`${channel.cwd}:${selected.path}:${selected.revision}:${selection?.generation}:${refresh}`}
        channelId={channel.channel_id} artefact={selected} onAttach={onAttached ? attach : undefined}
        attaching={captureState === "capturing"} attachDisabled={captureState !== "ready" || error?.stale === true} />
      : selectedPath ? <p className="artefact-notice" role="status">This artefact is no longer in this channel’s folder. It may have been renamed or moved. Open All artefacts to find available files.</p>
      : <div className="artefact-list">
        {!files.data?.length ? <div className="artefact-empty"><FileText /><h2>No artefacts yet</h2><p>Ask an agent to create a plan, document, PDF or interactive visualisation. Files saved for this channel appear here.</p></div> : null}
        {files.data?.map((file) => <button className="artefact-row" key={file.path} onClick={() => useUi.getState().openArtefact(channel.channel_id, channel.cwd, file.path)}>
          <span className="artefact-icon">{file.kind === "html" ? <FileCode /> : <FileText />}</span>
          <span className="artefact-main">
            <strong>{file.name}</strong>
            {file.path !== file.name ? <small className="fv-meta artefact-folder">{file.path.slice(0, file.path.length - file.name.length - 1)}</small> : null}
          </span>
          <span className="artefact-side">
            <small className="fv-meta" title={new Date(file.modified_at).toLocaleString()}>{relativeTime(file.modified_at, now)}</small>
            <small className="fv-meta">{file.kind === "markdown" ? "Markdown" : file.kind.toUpperCase()} · {bytes(file.size_bytes)}</small>
          </span>
        </button>)}
      </div>}
    <Dialog.Root open={confirmation !== null} onOpenChange={(open) => { if (!open && !saving) setAction(null); }}>
      {confirmation ? <Dialog.Portal><Dialog.Overlay className="fv-dialog-overlay" /><Dialog.Content className="fv-dialog fv-glass">
        <Dialog.Title className="fv-dialog-title">{confirmation.kind === "rename" ? "Rename artefact" : "Delete artefact"}</Dialog.Title>
        <Dialog.Description className="fv-dialog-desc">{confirmation.kind === "rename" ? `Rename ${confirmation.target.path} on disk. Keep the file extension.` : `Delete ${confirmation.target.path} from disk? This cannot be undone.`}</Dialog.Description>
        <form className="fv-field" onSubmit={(event) => { event.preventDefault(); void mutate(); }}>
          {confirmation.kind === "rename" ? <><label htmlFor="artefact-name">Filename</label><input id="artefact-name" className="fv-input" value={name} onChange={(event) => setName(event.target.value)} /></> : null}
          <div className="fv-dialog-actions">
            <button type="button" className="fv-btn fv-btn--ghost" disabled={saving} onClick={() => setAction(null)}>Cancel</button>
            <button className={`fv-btn ${confirmation.kind === "delete" ? "fv-btn--danger" : "fv-btn--primary"}`} disabled={!canSubmit}>{saving ? "Saving…" : confirmation.kind === "rename" ? "Rename" : "Delete"}</button>
          </div>
        </form>
      </Dialog.Content></Dialog.Portal> : null}
    </Dialog.Root>
  </div>;
}

type Preview = { kind: "markdown" | "html"; content: string; revision: string | null }
  | { kind: "pdf"; content: ArrayBuffer; revision: string | null };

function ArtefactView({ channelId, artefact, onAttach, attaching, attachDisabled }: {
  channelId: string; artefact: Artefact; onAttach?: (revision: string) => void; attaching: boolean; attachDisabled: boolean;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  const markRendered = useCallback(() => setRendered(true), []);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const { kind, path } = artefact;
        let result: Preview;
        if (kind === "html") {
          const ticket = await api.artefactPreview(channelId, path);
          result = { kind, content: assetUrl(ticket.url), revision: ticket.revision };
        } else {
          const response = await api.artefactContent(channelId, path, controller.signal);
          const revision = response.headers.get("X-Artefact-Revision");
          result = kind === "pdf" ? { kind, content: await response.arrayBuffer(), revision }
            : { kind, content: await response.text(), revision };
        }
        if (!controller.signal.aborted) setPreview(result);
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
    return () => controller.abort();
  }, [channelId, artefact.kind, artefact.path]);
  if (error) return <p className="artefact-notice" role="alert">{error}</p>;
  if (!preview) return <p className="artefact-notice" role="status">Loading preview…</p>;
  const { revision } = preview;
  return <>
    {revision ? <div className="artefact-attach-bar">
      <div className="artefact-version">
        <span>{artefact.path}</span>
        <span className="fv-meta">Revision {revision}</span>
      </div>
      {onAttach ? <button className="fv-btn" disabled={attachDisabled || (!rendered && preview.kind !== "markdown")}
        onClick={() => onAttach(revision)}><Paperclip /> {attaching ? "Attaching…" : "Attach this version"}</button> : null}
    </div> : null}
    {preview.kind === "pdf" ? <Suspense fallback={<p className="artefact-notice">Loading PDF viewer…</p>}>
      <PdfArtefact data={preview.content} onRendered={markRendered} />
    </Suspense> : preview.kind === "html" ? <iframe className="artefact-html" title={artefact.name} src={preview.content}
      sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={markRendered} />
      : <article className="artefact-markdown fv-markdown"><Markdown text={preview.content} handles={noHandles} agents={noAgents} /></article>}
  </>;
}
