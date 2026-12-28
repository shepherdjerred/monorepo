import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import type { CategoryFolderDto } from "@shepherdjerred/orange/shared/categories.ts";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";

export function Header(props: {
  readonly viewer: ViewerState | undefined;
  readonly pinnedFolders: readonly CategoryFolderDto[];
  readonly onOpenShortcuts: () => void;
}) {
  const account = props.viewer?.account ?? null;

  return (
    <header className="hn-header">
      <Link to="/" className="hn-logo-link" data-track="nav-home">
        <span className="hn-logo-mark" aria-hidden="true">
          O
        </span>
        <span>Orange</span>
      </Link>

      <nav className="hn-nav" aria-label="Primary feeds">
        {account?.preferences.defaultHome === "chrono" && (
          <>
            <Link to="/top" search={{ page: 1 }}>
              top
            </Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
          </>
        )}
        <Link to="/chrono" search={{ filter: undefined }}>
          chrono
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/new" search={{ page: 1 }}>
          new
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/best" search={{ page: 1 }}>
          best
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/front" search={{ day: undefined, page: 1 }}>
          past
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/comments" search={{ page: 1 }}>
          comments
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/ask" search={{ page: 1 }}>
          ask
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/show" search={{ page: 1 }}>
          show
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/jobs" search={{ page: 1 }}>
          jobs
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link
          to="/search"
          search={{
            q: "",
            type: "story",
            sort: "relevance",
            range: "all",
            page: 0,
          }}
        >
          search
        </Link>
        <span className="hn-nav-sep" aria-hidden="true">
          |
        </span>
        <Link to="/filters">filters</Link>
        {props.pinnedFolders.map((folder) => (
          <Fragment key={folder.id}>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/folder/$slug" params={{ slug: folder.slug }}>
              {folder.name}
            </Link>
          </Fragment>
        ))}
        {account !== null && (
          <>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link
              to="/user/$username"
              params={{ username: account.hnUsername }}
              search={{ tab: "threads", page: 1 }}
            >
              threads
            </Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/submit">submit</Link>
          </>
        )}
      </nav>

      <div className="hn-header-right">
        {account === null ? (
          <>
            <Link to="/settings">settings</Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/login">login</Link>
          </>
        ) : (
          <>
            <Link
              to="/user/$username"
              params={{ username: account.hnUsername }}
              search={{ tab: undefined, page: 1 }}
            >
              {account.hnUsername}
              {account.hnKarma === null ? "" : ` (${String(account.hnKarma)})`}
            </Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/saved" search={{ kind: undefined }}>
              saved
            </Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/notes">notes</Link>
            <span className="hn-nav-sep" aria-hidden="true">
              |
            </span>
            <Link to="/settings">settings</Link>
          </>
        )}
        <button
          type="button"
          className="hn-shortcuts-btn"
          title="Keyboard shortcuts (?)"
          aria-label="Keyboard shortcuts"
          data-track="open-shortcuts"
          onClick={props.onOpenShortcuts}
        >
          ?
        </button>
      </div>
    </header>
  );
}
