import type { IssueDetailData } from "#client/data/api.ts";
import { Section } from "@shepherdjerred/console-ui";
import { AttachmentFiles } from "#client/ui/attachment-files.tsx";

type File = IssueDetailData["attachments"][number];
const url = (file: File) =>
  `/attachments/${file.id}/${encodeURIComponent(file.filename)}`;

/** The issue's files as a section of thumbnails and links. */
export function IssueAttachments({ files }: { files: File[] }) {
  if (files.length === 0) return null;
  return (
    <Section title="Attachments" count={files.length}>
      <AttachmentFiles
        className="ui-section-body attachments issue-attachments"
        files={files.map((file) => ({ ...file, url: url(file) }))}
      />
    </Section>
  );
}
