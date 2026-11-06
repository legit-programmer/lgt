import * as Dialog from "@radix-ui/react-dialog";
import { Download, X } from "lucide-react";
import { useState } from "react";
import { api } from "../../api/client";
import type { AttachmentSummary } from "../../api/types";
import { bytes, plural } from "../../lib/format";
import { downloadAttachment, useBlobUrl } from "../../lib/media";
import { reportError } from "../../store/workspace";

/**
 * Images a tool returned (screenshots, renders), stored by the backend as
 * attachments of the tool_result event. Thumbnails sit under the tool row;
 * clicking one opens the full image.
 */
export function ToolImages({ images, omitted }: { images: AttachmentSummary[]; omitted?: number }) {
  const [open, setOpen] = useState<AttachmentSummary | null>(null);
  if (!images.length && !omitted) return null;
  return (
    <div className="fv-tool-images">
      {images.map((image) => <Thumbnail key={image.attachment_id} image={image} onOpen={() => setOpen(image)} />)}
      {omitted ? (
        <span className="fv-meta fv-tool-images-note">{plural(omitted, "image")} not kept: over the attachment size limit or channel quota</span>
      ) : null}
      <Dialog.Root open={open !== null} onOpenChange={(value) => { if (!value) setOpen(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fv-dialog-overlay" />
          <Dialog.Content className="fv-dialog fv-glass fv-image-viewer" aria-describedby={undefined}>
            {open ? <Viewer image={open} /> : null}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function Thumbnail({ image, onOpen }: { image: AttachmentSummary; onOpen: () => void }) {
  const thumb = useBlobUrl(api.thumbnailUrl(image.attachment_id));
  return (
    <button type="button" className="fv-tool-image" onClick={onOpen}
      aria-label={`Open image ${image.filename}`} title={`${image.filename} · ${bytes(image.size_bytes)}`}>
      {thumb.src ? <img src={thumb.src} alt="" /> : <span className={`fv-tool-image-wait${thumb.failed ? " is-failed" : ""}`} />}
    </button>
  );
}

function Viewer({ image }: { image: AttachmentSummary }) {
  const url = api.attachmentUrl(image.attachment_id);
  const full = useBlobUrl(url);
  const save = () => {
    void downloadAttachment(url, image.filename).catch(reportError);
  };
  return (
    <>
      <div className="fv-image-viewer-head">
        <Dialog.Title className="fv-dialog-title">{image.filename}</Dialog.Title>
        <span className="fv-meta">{bytes(image.size_bytes)}</span>
        <button type="button" className="fv-btn fv-btn--ghost fv-btn--sm" onClick={save}><Download /> Save</button>
        <Dialog.Close asChild>
          <button type="button" className="fv-icon-btn" aria-label="Close image"><X /></button>
        </Dialog.Close>
      </div>
      <div className="fv-image-viewer-body">
        {full.src ? <img src={full.src} alt={image.filename} />
          : <p className="fv-meta">{full.failed ? "The image could not be loaded." : "Loading…"}</p>}
      </div>
    </>
  );
}
