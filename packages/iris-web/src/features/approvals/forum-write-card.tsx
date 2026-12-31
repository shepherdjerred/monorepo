import {
  ExpandablePreview,
  readString,
  type DetailRecord,
} from "#src/features/approvals/approval-field-utils.tsx";

const ACTION_LABELS: Readonly<Record<string, string>> = {
  post: "New thread",
  reply: "Reply",
  edit: "Replace post",
};

function describeTarget(details: DetailRecord): string {
  const forumId = readString(details, "forumId");
  if (forumId !== "") {
    return `${readString(details, "forumTitle")} (forum ${forumId})`;
  }
  const threadTitle = readString(details, "threadTitle");
  const postId = readString(details, "postId");
  if (postId === "") {
    return `${threadTitle} (thread ${readString(details, "threadId")})`;
  }
  const author = readString(details, "postAuthor");
  return `${threadTitle} (post ${postId}${author === "" ? "" : ` by ${author}`})`;
}

export function ForumWriteCard({
  details,
  compact,
}: {
  readonly details: DetailRecord;
  readonly compact: boolean;
}) {
  const action = readString(details, "action");
  const title = readString(details, "title");
  return (
    <div className="iris-approval-card-body">
      <div className="iris-approval-msg-card">
        <div className="iris-approval-box-head">
          <span className="iris-approval-title">{describeTarget(details)}</span>
          <span className="iris-approval-tag">
            {ACTION_LABELS[action] ?? action}
          </span>
        </div>
        {title === "" ? null : (
          <div className="iris-approval-msg-body">
            <strong>{title}</strong>
          </div>
        )}
        <ExpandablePreview
          text={readString(details, "message")}
          compact={compact}
          variant="bubble"
        />
      </div>
    </div>
  );
}
