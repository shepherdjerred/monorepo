import {
  ChevronDown,
  CircleHelp,
  Inbox,
  LogOut,
  type LucideIcon,
  Settings,
  Wrench,
} from "lucide-react";
import { Link } from "react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@scout-for-lol/design-system/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { resetIdentity, trackAndFlush } from "#src/lib/analytics.ts";
import {
  operationsNavVisible,
  resolveOperationsAccess,
} from "#src/lib/operations/operations-access.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { accountMenuItems } from "#src/lib/routes/app-navigation.ts";

async function logout() {
  // Flush the sign-out event before we navigate away — the `location.assign`
  // below would otherwise destroy a still-queued or in-flight analytics request
  // (same race the login / bot-install links handle via trackOutboundClick).
  await trackAndFlush("sign_out");
  // Only after that flush: resetting first would strip the identity off the
  // sign_out event itself. This unbinds the Discord user so the next person to
  // use a shared browser starts a fresh anonymous person.
  resetIdentity();
  // Always navigate to /app/login, even if the fetch fails — the user
  // expects "Sign out" to land them on the login page regardless.
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
      signal: AbortSignal.timeout(10_000),
    });
  } finally {
    globalThis.location.assign("/app/login");
  }
}

const ICONS: Readonly<Record<string, LucideIcon>> = {
  "/settings": Settings,
  "/feedback": CircleHelp,
  "/operations/matches": Wrench,
  "/operations/inbox": Inbox,
};

function useAccountMenu() {
  const trpc = useTRPC();
  // This one answers by refusing: the operations procedures throw FORBIDDEN
  // for a non-operator and NOT_FOUND for a disabled console, so a successful
  // answer is the whole signal and a retry would only repeat the refusal.
  const operations = useQuery(
    trpc.operations.availability.queryOptions(undefined, { retry: false }),
  );
  const inbox = useQuery(
    trpc.operations.inbox.availability.queryOptions(undefined, {
      retry: false,
    }),
  );
  const replies = useQuery(
    trpc.feedback.unread.queryOptions(undefined, { refetchInterval: 30_000 }),
  );
  const inboxAvailable = inbox.data?.available === true;
  const unread: Readonly<Record<string, number>> = {
    "/feedback": replies.data?.count ?? 0,
    "/operations/inbox": inboxAvailable ? (inbox.data?.unreadCount ?? 0) : 0,
  };
  const items = accountMenuItems({
    operationsAvailable: operationsNavVisible(
      resolveOperationsAccess({
        hasData: operations.data !== undefined,
        error: operations.error,
      }),
    ),
    inboxAvailable,
  }).map((item) => ({ ...item, unread: unread[item.to] ?? 0 }));
  return {
    items,
    unread: items.reduce((total, item) => total + item.unread, 0),
  };
}

/**
 * Account dropdown anchored to the navbar's `@username`. Theme selection lives
 * in the global navbar so it is available consistently on every surface.
 */
export function UserMenu(props: { username: string }) {
  const signOut = useMutation({ mutationFn: logout, networkMode: "always" });
  const menu = useAccountMenu();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 max-w-28 gap-1.5 text-sm font-medium sm:max-w-52"
          aria-label={
            menu.unread === 0
              ? `Account: ${props.username}`
              : `Account: ${props.username}, ${menu.unread.toString()} unread`
          }
        >
          <span className="truncate">@{props.username}</span>
          {menu.unread === 0 ? null : (
            <span
              className="size-2 shrink-0 rounded-full bg-scout-primary"
              aria-hidden="true"
            />
          )}
          <ChevronDown
            className="h-4 w-4 shrink-0 opacity-60"
            aria-hidden="true"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} className="w-52">
        <DropdownMenuLabel className="font-normal !text-left !block px-2 py-1.5">
          <span className="block break-all text-xs font-semibold text-scout-ink">
            @{props.username}
          </span>
          <span className="block text-[11px] text-scout-subtle">
            Signed in with Discord
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {menu.items.map((item) => {
          const Icon = ICONS[item.to];
          return (
            <DropdownMenuItem key={item.to} asChild className="gap-2 text-xs">
              <Link to={item.to}>
                {Icon === undefined ? null : (
                  <Icon
                    className="size-3.5 text-scout-subtle"
                    aria-hidden="true"
                  />
                )}
                <span>{item.label}</span>
                {item.unread === 0 ? null : (
                  <span className="ml-auto font-semibold tabular-nums">
                    {item.unread}
                    <span className="sr-only"> unread</span>
                  </span>
                )}
              </Link>
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="gap-2 text-xs text-scout-danger focus:bg-scout-danger-fill/10 focus:text-scout-danger"
          disabled={signOut.isPending}
          onSelect={() => {
            signOut.mutate();
          }}
        >
          <LogOut className="size-3.5" aria-hidden="true" />
          <span>Sign out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
