import { parseEntityLink } from "@shepherdjerred/ops-model/entity-refs.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

type MarkdownEntity = {
  readonly kind: "pull-request" | "tracker-issue" | "forum-thread" | "error";
  readonly label: string;
};

const TRACKER_ISSUE = /^\/issues\/((?!FM-)[a-z][a-z0-9]{0,19}-[1-9]\d*)\/?$/iu;
const FORUM_THREAD = /^\/forum\/(FM-[1-9]\d*)\/?$/iu;
const UUID = String.raw`[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}`;
const ERROR_DETAILS = new RegExp(
  String.raw`^/issues/(?<issue>ERR-[1-9]\d*|${UUID})(?:/events/(?<event>${UUID}|[\da-f]{32}))?/?$`,
  "iu",
);

function errorEntity(pathname: string): MarkdownEntity | null {
  const groups = ERROR_DETAILS.exec(pathname)?.groups;
  const issue = groups?.["issue"];
  if (issue === undefined) return null;
  const label = /^ERR-/iu.test(issue)
    ? issue.toUpperCase()
    : `Error ${issue.slice(0, 8)}`;
  const event = groups?.["event"];
  return {
    kind: "error",
    label:
      event === undefined ? label : `${label} · Event ${event.slice(0, 8)}`,
  };
}

export function markdownEntity(href: string): MarkdownEntity | null {
  if (!/^https:\/\//iu.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;

  switch (url.origin) {
    case "https://github.com": {
      const ref = parseEntityLink("pr", url.href);
      return ref === null ? null : { kind: "pull-request", label: ref.id };
    }
    case APP_HOSTS.tracker: {
      const issue = TRACKER_ISSUE.exec(url.pathname)?.[1];
      if (issue !== undefined)
        return { kind: "tracker-issue", label: issue.toUpperCase() };
      const thread = FORUM_THREAD.exec(url.pathname)?.[1];
      return thread === undefined
        ? null
        : { kind: "forum-thread", label: thread.toUpperCase() };
    }
    case APP_HOSTS.errors:
      return errorEntity(url.pathname);
    default:
      return null;
  }
}
