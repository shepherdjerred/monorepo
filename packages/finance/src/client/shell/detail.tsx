/** Opening and closing the one sheet a page can have, through its address. */

import {
  type DetailSearch,
  NO_DETAIL,
} from "@shepherdjerred/finance/client/search.ts";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";

export function DetailLink({
  detail,
  className,
  children,
}: {
  readonly detail: Partial<DetailSearch>;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <Link
      to="."
      search={(previous) => ({ ...previous, ...NO_DETAIL, ...detail })}
      state={{ openedDetail: true }}
      resetScroll={false}
      activeProps={{ "aria-current": undefined }}
      className={className}
    >
      {children}
    </Link>
  );
}

/** Goes back when the page opened it; a shared link has no page to go back to. */
export function useCloseDetail(): () => void {
  const router = useRouter();
  const navigate = useNavigate();
  const wasOpenedHere = useLocation({
    select: (location) => location.state.openedDetail === true,
  });
  return () => {
    if (wasOpenedHere) {
      router.history.back();
      return;
    }
    void navigate({
      to: ".",
      search: (previous) => ({ ...previous, ...NO_DETAIL }),
      replace: true,
      resetScroll: false,
    });
  };
}
