import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AttachmentSummary } from "../../api/types";
import { ToolImages } from "./ToolImages";

vi.mock("../../api/client", () => ({
  api: {
    attachmentUrl: (id: string) => `http://localhost:8000/attachments/${id}`,
    thumbnailUrl: (id: string) => `http://localhost:8000/attachments/${id}/thumbnail`,
  },
}));
vi.mock("../../lib/media", () => ({
  useBlobUrl: (url: string | null) => ({ src: url ? `blob:${url}` : null, failed: false }),
  downloadAttachment: vi.fn(),
}));

const shot: AttachmentSummary = { attachment_id: "a1", filename: "tool-image-1.png", media_type: "image/png", size_bytes: 2048 };

afterEach(cleanup);

it("shows each tool image as a thumbnail that opens the full image", () => {
  const { container } = render(<ToolImages images={[shot]} />);
  expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:http://localhost:8000/attachments/a1/thumbnail");
  fireEvent.click(screen.getByRole("button", { name: "Open image tool-image-1.png" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("img")?.getAttribute("src")).toBe("blob:http://localhost:8000/attachments/a1");
  expect(screen.getByRole("button", { name: /Save/ })).toBeTruthy();
});

it("says when images were left out, and renders nothing without images", () => {
  render(<ToolImages images={[]} omitted={2} />);
  expect(screen.getByText(/2 images not kept/)).toBeTruthy();
  cleanup();
  const { container } = render(<ToolImages images={[]} />);
  expect(container.innerHTML).toBe("");
});
