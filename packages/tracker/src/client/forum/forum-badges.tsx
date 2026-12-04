import { Paperclip } from "lucide-react";
import { AttachmentFiles } from "#client/ui/attachment-files.tsx";
import type { ForumAttachment } from "./data.ts";

export function ForumAttachments({
  files,
  headingLevel = "h2",
}: {
  files: readonly ForumAttachment[];
  headingLevel?: "h2" | "h3";
}) {
  if (files.length === 0) {
    return null;
  }
  const Heading = headingLevel;
  return (
    <div className="attachments forum-attachments">
      <Heading className="forum-attachments-heading">
        <Paperclip size={14} aria-hidden="true" />
        Attachments
      </Heading>
      <AttachmentFiles className="forum-attachment-items" files={files} />
    </div>
  );
}
