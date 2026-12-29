import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { MeSchema } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { FailureNotice } from "./failure-notice.tsx";
import { Header, Legend } from "./header.tsx";
import { Home } from "./pages/home.tsx";
import { HistoryPage } from "./history/history-page.tsx";
import { LibraryPage } from "./library/library-page.tsx";
import { LivePage } from "./live/live-page.tsx";
import { SupportPage } from "./pages/support.tsx";
import { BrowsePage } from "./music/browse-page.tsx";
import { PlaylistPage } from "./playlists/playlist-page.tsx";
import { PlaylistsPage } from "./playlists/playlists-page.tsx";
import { signInReturnTo } from "./playlists/playlist-model.ts";
import { Rail } from "./room/rail.tsx";
import { RemoteProvider, type Me } from "./remote.tsx";
import { Results } from "./search/results.tsx";
import { useQuery } from "./search/search-box.tsx";
import { requestFailure, useLoad } from "./use-load.ts";
import { useTelemetry } from "./telemetry/track.ts";
import { useRoom } from "./room/use-room.ts";
import "./styles/shell.css";

const TITLES: Readonly<Record<string, string>> = {
  "/library": "Library",
  "/playlists": "Playlists",
  "/live": "Live games",
  "/history": "History",
  "/support": "Support",
  // Detail routes name their kind; the item's own title stays out of the tab title.
  "/playlists/": "Playlist",
  "/album/": "Album",
  "/artist/": "Artist",
};

/** The title key for a path: the path itself, or its first segment for a detail route. */
function titleKey(pathname: string): string {
  const slash = pathname.indexOf("/", 1);
  return slash === -1 ? pathname : pathname.slice(0, slash + 1);
}

function usePageTitle(query: string) {
  const { pathname } = useLocation();
  useEffect(() => {
    const name =
      query === ""
        ? (TITLES[titleKey(pathname)] ?? "Home")
        : "Search: " + query;
    document.title = name + " · Streambot";
  }, [pathname, query]);
}

function SignIn() {
  const { pathname, search } = useLocation();
  const href =
    "/api/auth/discord/start?" +
    new URLSearchParams({
      returnTo: signInReturnTo(pathname, search),
    }).toString();
  return (
    <main className="welcome">
      <h1 className="page-heading">Streambot</h1>
      <p>
        Play music and video in your Discord voice channel. Listen puts audio in
        the channel for everyone; Watch starts a stream people open.
      </p>
      <a className="btn btn-watch" href={href}>
        Sign in with Discord
      </a>
    </main>
  );
}

function SearchOrHome() {
  const [query] = useQuery();
  return query.trim() === "" ? <Home /> : <Results query={query} />;
}

function Remote(props: { me: Me }) {
  const [guildHint, setGuildHint] = useState<string | null>(null);
  const room = useRoom(guildHint, true);
  const [query] = useQuery();
  usePageTitle(query);
  return (
    <RemoteProvider
      me={props.me}
      view={Loaded.getOrElse(room.state, null)}
      connection={room.connection}
      chooseGuild={setGuildHint}
      reconnect={room.reconnect}
    >
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Header />
      <div className="layout">
        <main id="main" className="content" tabIndex={-1}>
          <Legend />
          <Routes>
            <Route path="/" element={<SearchOrHome />} />
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/playlists" element={<PlaylistsPage />} />
            <Route path="/playlists/:id" element={<PlaylistPage />} />
            <Route path="/live" element={<LivePage />} />
            <Route path="/history" element={<HistoryPage />} />
            {props.me.supportAvailable === true && (
              <Route path="/support" element={<SupportPage />} />
            )}
            <Route path="/album/:id" element={<BrowsePage kind="album" />} />
            <Route path="/artist/:id" element={<BrowsePage kind="artist" />} />
            <Route path="*" element={<Navigate replace to="/" />} />
          </Routes>
        </main>
        <Rail />
      </div>
      <footer className="footer">
        <span className="footer-credit">
          <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
            <img src="/tmdb.svg" alt="TMDB" width="46" height="20" />
          </a>
          This product uses the TMDB API but is not endorsed or certified by
          TMDB. Video thumbnails are provided by YouTube.
        </span>
      </footer>
    </RemoteProvider>
  );
}

/** Sign-in gate, then the remote: header, the current page, and the now-playing rail. */
export function App() {
  const me = useLoad("/api/me", MeSchema);
  const session = Loaded.strict(me.state);
  useTelemetry(session);
  return (
    <LoadingBlock
      values={{ session }}
      delayMs={0}
      minDurationMs={0}
      fallback={
        <main className="welcome" aria-busy="true">
          <p className="muted">Connecting to Streambot…</p>
        </main>
      }
      renderError={(errors) => {
        const failure = requestFailure(errors);
        return failure.status === 401 ? (
          <SignIn />
        ) : (
          <main className="welcome">
            <h1 className="page-heading">Streambot</h1>
            <p className="status">
              <FailureNotice failure={failure} onRetry={me.retry} />
            </p>
          </main>
        );
      }}
    >
      {({ session: data }) =>
        data.guilds.length === 0 ? (
          <main className="welcome">
            <h1 className="page-heading">No shared servers</h1>
            <p>
              Streambot needs to be in a Discord server you belong to. Sign in
              again after it joins one.
            </p>
          </main>
        ) : (
          <Remote key={data.user.userId} me={data} />
        )
      }
    </LoadingBlock>
  );
}
