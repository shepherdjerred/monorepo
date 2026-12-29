import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { useQueryClient } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useNavigate,
  useParams,
  useRouter,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import { createContext, useCallback, useContext, useState } from "react";
import { z } from "zod";
import { NewChatView } from "#src/app/new-chat-view.tsx";
import { BrainView } from "#src/features/brain/brain-view.tsx";
import { ChatView } from "#src/features/chat/chat-view.tsx";
import { LibraryView } from "#src/features/library/library-view.tsx";
import { AppShell } from "#src/features/shell/app-shell.tsx";
import { useTRPC } from "#src/sync/trpc.ts";
import { runDocumentViewTransition } from "#src/sync/view-transitions.ts";

const TopicParamsSchema = z.object({
  sessionId: z.string().min(1),
});

const SessionSearchSchema = z.object({
  msg: z.string().min(1).optional(),
});

type ScopedTitle = {
  readonly scopeKey: string;
  readonly title: string;
};

type SetRouteTitle = (sessionId: string, title: string) => void;

const RouteTitleContext = createContext<SetRouteTitle>(() => {
  // No-op outside RootShell.
});

function validateSessionSearch(search: Record<string, unknown>): {
  readonly msg?: string | undefined;
} {
  const parsed = SessionSearchSchema.safeParse(search);
  return parsed.success ? parsed.data : {};
}

function deriveActiveSessionId(pathname: string): string {
  if (pathname === "/new" || pathname.startsWith("/new/")) return "new";
  if (pathname === "/library" || pathname.startsWith("/library/")) {
    return "library";
  }
  if (pathname === "/brain" || pathname.startsWith("/brain/")) return "brain";
  if (pathname.startsWith("/c/")) {
    const raw = pathname.slice("/c/".length).split("/")[0] ?? "";
    if (raw !== "") {
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return "home";
}

function resolveDefaultTitle(
  activeSessionId: string,
  cachedSessions: readonly SessionMeta[] | undefined,
): string {
  switch (activeSessionId) {
    case "home":
      return "Home";
    case "new":
      return "New chat";
    case "library":
      return "Library";
    case "brain":
      return "Agent Brain";
    default: {
      const matched = cachedSessions?.find((s) => s.id === activeSessionId);
      if (matched !== undefined) {
        return matched.kind === "home" ? "Home" : matched.title;
      }
      return "Topic Chat";
    }
  }
}

type RouteTransitionType = "forward" | "backward" | "route-fade";

function resolveRouteTransitionType(
  currentId: string,
  targetId: string,
): RouteTransitionType | null {
  if (currentId === targetId) return null;
  if (currentId === "home") return "forward";
  if (targetId === "home") return "backward";
  return "route-fade";
}

function resolveLostRouteFocusTarget(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  if (
    active !== null &&
    active !== document.body &&
    active !== document.documentElement
  ) {
    return null;
  }
  return document.querySelector<HTMLElement>("#main-heading");
}

function useNavigateSession() {
  const navigate = useNavigate();
  const router = useRouter();
  return useCallback(
    (
      targetId: string,
      messageId?: string,
      opts?: { readonly replace?: boolean },
    ) => {
      const search = messageId === undefined ? {} : { msg: messageId };
      const replace = opts?.replace ?? false;
      const performNavigate = () => {
        switch (targetId) {
          case "home":
            return navigate({ to: "/", search, replace });
          case "new":
            return navigate({ to: "/new", replace });
          case "library":
            return navigate({ to: "/library", replace });
          case "brain":
            return navigate({ to: "/brain", replace });
          default:
            return navigate({
              to: "/c/$sessionId",
              params: { sessionId: targetId },
              search,
              replace,
            });
        }
      };

      const currentId = deriveActiveSessionId(router.state.location.pathname);
      const transitionType = replace
        ? null
        : resolveRouteTransitionType(currentId, targetId);
      if (transitionType === null) {
        void performNavigate();
        return;
      }

      runDocumentViewTransition(
        async () => {
          await performNavigate();
        },
        {
          types: [transitionType],
          focusTarget: resolveLostRouteFocusTarget,
        },
      );
    },
    [navigate, router],
  );
}

function RootShell() {
  const handleNavigateSession = useNavigateSession();
  const locationToken = useRouterState({
    select: (state) =>
      `${state.location.pathname}\0${state.location.state.__TSR_key ?? state.location.state.key ?? ""}`,
  });
  const separatorIndex = locationToken.indexOf("\0");
  const pathname =
    separatorIndex === -1
      ? locationToken
      : locationToken.slice(0, separatorIndex);
  const visitKey =
    separatorIndex === -1 ? "" : locationToken.slice(separatorIndex + 1);
  const activeSessionId = deriveActiveSessionId(pathname);
  const titleScopeKey = `${activeSessionId}\0${visitKey}`;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [sessionTitle, setSessionTitle] = useState<ScopedTitle | null>(null);

  const setRouteTitle = useCallback<SetRouteTitle>(
    (sessionId, title) => {
      const scopeKey = `${sessionId}\0${visitKey}`;
      setSessionTitle((prev) =>
        prev?.scopeKey === scopeKey && prev.title === title
          ? prev
          : { scopeKey, title },
      );
    },
    [visitKey],
  );

  const cachedSessions = queryClient.getQueryData(
    trpc.sessions.list.queryKey(),
  );
  const defaultTitle = resolveDefaultTitle(activeSessionId, cachedSessions);
  const pageTitle =
    sessionTitle?.scopeKey === titleScopeKey
      ? sessionTitle.title
      : defaultTitle;

  return (
    <RouteTitleContext.Provider value={setRouteTitle}>
      <AppShell
        activeSessionId={activeSessionId}
        pageTitle={pageTitle}
        onNavigateSession={handleNavigateSession}
      >
        <Outlet />
      </AppShell>
    </RouteTitleContext.Provider>
  );
}

function SessionPage({
  sessionId,
  highlightMessageId,
}: {
  readonly sessionId: string;
  readonly highlightMessageId?: string | undefined;
}) {
  const handleNavigateSession = useNavigateSession();
  const setRouteTitle = useContext(RouteTitleContext);
  const handleSessionTitle = useCallback(
    (title: string) => {
      setRouteTitle(sessionId, title);
    },
    [sessionId, setRouteTitle],
  );

  return (
    <ChatView
      sessionId={sessionId}
      highlightMessageId={highlightMessageId}
      onNavigateSession={handleNavigateSession}
      onSessionTitle={handleSessionTitle}
    />
  );
}

function NewChatPage() {
  const handleNavigateSession = useNavigateSession();
  return <NewChatView onNavigateSession={handleNavigateSession} />;
}

function LibraryPage() {
  const handleNavigateSession = useNavigateSession();
  return <LibraryView onNavigateSession={handleNavigateSession} />;
}

function BrainPage() {
  const handleNavigateSession = useNavigateSession();
  return <BrainView onNavigateSession={handleNavigateSession} />;
}

const rootRoute = createRootRoute({
  component: RootShell,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validateSessionSearch,
  component: function HomeRouteComponent() {
    const rawSearch: unknown = useSearch({ strict: false });
    const parsedSearch = SessionSearchSchema.safeParse(rawSearch);
    return (
      <SessionPage
        sessionId="home"
        highlightMessageId={
          parsedSearch.success ? parsedSearch.data.msg : undefined
        }
      />
    );
  },
});

const newChatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/new",
  component: NewChatPage,
});

const topicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/c/$sessionId",
  validateSearch: validateSessionSearch,
  component: function TopicRouteComponent() {
    const rawParams: unknown = useParams({ strict: false });
    const parsed = TopicParamsSchema.safeParse(rawParams);
    const rawSearch: unknown = useSearch({ strict: false });
    const parsedSearch = SessionSearchSchema.safeParse(rawSearch);
    return (
      <SessionPage
        sessionId={parsed.success ? parsed.data.sessionId : "home"}
        highlightMessageId={
          parsedSearch.success ? parsedSearch.data.msg : undefined
        }
      />
    );
  },
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  component: LibraryPage,
});

const brainRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/brain",
  component: BrainPage,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  newChatRoute,
  topicRoute,
  libraryRoute,
  brainRoute,
]);

export const irisRouter = createRouter({
  routeTree,
});
