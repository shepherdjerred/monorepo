import { CircleDot, Clock, Pin } from "lucide-react";
import { Chip, StatusGlyph } from "@shepherdjerred/console-ui";
import type { ForumKind } from "#shared/forum.ts";
import type { Post } from "./data.ts";

const kindLabel: Record<ForumKind, string> = {
  notice: "Notice",
  discussion: "Discussion",
  question: "Question",
  decision: "Decision",
};

export function ForumPinnedChip() {
  return (
    <Chip>
      <Pin aria-hidden="true" />
      Pinned
    </Chip>
  );
}

/** The thread's kind as a tag; a notice carries the warning colour. */
export function ForumKindChip({ kind }: { kind: ForumKind }) {
  return kind === "notice" ? (
    <Chip severity="warning">{kindLabel[kind]}</Chip>
  ) : (
    <Chip>{kindLabel[kind]}</Chip>
  );
}

/** Where the thread stands, as a glyph and its word. */
export function ForumStatus({
  post,
}: {
  post: Pick<Post, "kind" | "state" | "expired" | "answered">;
}) {
  if (post.state === "resolved") {
    return <StatusGlyph severity="ok" label="Resolved" />;
  }
  if (post.expired) {
    return <StatusGlyph severity="warning" icon={Clock} label="Expired" />;
  }
  return post.kind === "question" && post.answered ? (
    <StatusGlyph severity="ok" label="Answered" />
  ) : (
    <StatusGlyph severity="info" icon={CircleDot} label="Active" />
  );
}
