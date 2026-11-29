import { ChevronDownIcon } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { classNames } from "#client/ui/class-names.ts";
import { StatePill } from "#client/ui/poster-card.tsx";
import styles from "./home.module.css";
import type { OnTheWayTitle } from "./model.ts";

const cx = classNames(styles);

function watchDismissal(
  root: HTMLDivElement,
  pointerInside: () => boolean,
  dismiss: () => void,
) {
  const outside = (target: EventTarget | null) =>
    target instanceof Node && !root.contains(target);
  const press = (event: PointerEvent) => {
    if (outside(event.target)) dismiss();
  };
  const focus = (event: FocusEvent) => {
    if (!pointerInside() && outside(event.target)) dismiss();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") dismiss();
  };
  document.addEventListener("pointerdown", press);
  document.addEventListener("focusin", focus);
  document.addEventListener("keydown", escape);
  return () => {
    document.removeEventListener("pointerdown", press);
    document.removeEventListener("focusin", focus);
    document.removeEventListener("keydown", escape);
  };
}

/** The badge discloses a recent qBittorrent sample without acting on it. */
export function DownloadBadge({
  title,
  stage,
  download,
}: {
  title: string;
  stage: OnTheWayTitle["stage"];
  download: NonNullable<OnTheWayTitle["download"]>;
}) {
  const id = useId();
  const hovered = useRef(false);
  const [open, setOpen] = useState<"interest" | "pressed" | null>(null);
  const [expiredAt, setExpiredAt] = useState<number | null>(null);
  const { expiresAt, text } = download;
  const visible = open !== null && expiredAt !== expiresAt;
  const attachBadge = useCallback(
    (root: HTMLDivElement | null) => {
      if (root === null) return;
      // A failed refresh can leave an old answer in the query cache.
      const expiry = globalThis.setTimeout(
        () => {
          setExpiredAt(expiresAt);
          setOpen(null);
          hovered.current = false;
        },
        Math.max(0, expiresAt - Date.now()),
      );
      const stop = visible
        ? watchDismissal(
            root,
            () => hovered.current,
            () => {
              setOpen(null);
            },
          )
        : undefined;
      return () => {
        globalThis.clearTimeout(expiry);
        stop?.();
      };
    },
    [expiresAt, visible],
  );

  if (expiredAt === expiresAt) {
    return (
      <p className={cx("itemState")}>
        <StatePill state={stage} />
      </p>
    );
  }
  return (
    <div
      className={cx("downloadBadge")}
      ref={attachBadge}
      onPointerLeave={(event) => {
        hovered.current = false;
        if (event.currentTarget.querySelector(":focus-visible") === null)
          setOpen((previous) => (previous === "interest" ? null : previous));
      }}
    >
      <button
        type="button"
        className={cx("downloadTrigger")}
        aria-label={`${stage.label} details for ${title}`}
        aria-expanded={visible}
        aria-controls={id}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          hovered.current = true;
          setOpen((previous) => previous ?? "interest");
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible"))
            setOpen((previous) => previous ?? "interest");
        }}
        onClick={() => {
          setOpen("pressed");
        }}
      >
        <StatePill state={stage} />
        <ChevronDownIcon aria-hidden="true" />
      </button>
      <span id={id} className={cx("downloadTip")} hidden={!visible}>
        {text}
      </span>
    </div>
  );
}
