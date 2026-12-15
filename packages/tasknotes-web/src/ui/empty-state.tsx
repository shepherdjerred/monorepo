import { Icon } from "./icons.tsx";

type EmptyKind =
  | "inbox"
  | "today"
  | "upcoming"
  | "completed"
  | "search"
  | "project";

function kindForTitle(title: string): EmptyKind {
  if (title === "Inbox") return "inbox";
  if (title === "Today") return "today";
  if (title === "Upcoming") return "upcoming";
  if (title === "Completed") return "completed";
  if (title === "Search") return "search";
  return "project";
}

const COPY: Record<EmptyKind, { heading: string; detail: string }> = {
  inbox: {
    heading: "Inbox is clear.",
    detail: "Capture new ideas anytime with Q, then organize them when ready.",
  },
  today: {
    heading: "Nothing due today.",
    detail: "You’re all caught up. Enjoy a calm, focused day.",
  },
  upcoming: {
    heading: "No tasks scheduled in this period.",
    detail: "Plan ahead by adding a task to any day above.",
  },
  completed: {
    heading: "Nothing completed yet.",
    detail: "Finished tasks will gather here, grouped by day.",
  },
  search: {
    heading: "Search your workspace",
    detail: "Find tasks, notes, projects, labels, and saved filters.",
  },
  project: {
    heading: "No tasks in this view yet.",
    detail: "Add your first task below to get moving.",
  },
};

function EmptyIllustration(props: { kind: EmptyKind }) {
  return (
    <svg className="empty-illustration" viewBox="0 0 120 88" aria-hidden="true">
      <circle cx="60" cy="44" r="34" className="empty-art-halo" />
      <path
        d="M60 18 L84 32 L76 68 L44 68 L36 32 Z"
        className="empty-art-gem"
      />
      <path d="M60 18 L84 32 L60 44 Z" className="empty-art-facet" />
      {props.kind === "search" ? (
        <circle cx="58" cy="45" r="9" className="empty-art-stroke" />
      ) : (
        <path d="M49 46 L57 54 L73 36" className="empty-art-stroke" />
      )}
    </svg>
  );
}

export function EmptyState(props: {
  title: string;
  heading?: string;
  detail?: string;
}) {
  const kind = kindForTitle(props.title);
  const copy = COPY[kind];
  return (
    <div className="empty empty-warm">
      <EmptyIllustration kind={kind} />
      <span className="visually-hidden">
        <Icon name={kind === "inbox" ? "tray" : "check"} />
      </span>
      <p className="empty-heading">{props.heading ?? copy.heading}</p>
      <p className="empty-detail">{props.detail ?? copy.detail}</p>
    </div>
  );
}
