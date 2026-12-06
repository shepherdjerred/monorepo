import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  PrintedTrack,
  type PrintedTrackKind,
} from "#client/modals/printed-tracks.tsx";
import type { ViewerGameState } from "#engine/types/projection.ts";

function inInspection(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-inspection-chain]") !== null
  );
}

export function TrackPullout({
  kind,
  state,
  label,
  detail,
  children,
  active,
  setActive,
}: {
  kind: PrintedTrackKind;
  state: ViewerGameState;
  label: string;
  detail: string;
  children: ReactNode;
  active: PrintedTrackKind | null;
  setActive: (kind: PrintedTrackKind | null) => void;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const pinned = useRef(false);
  const open = active === kind;
  const [position, setPosition] = useState<CSSProperties>({});
  const show = () => {
    setActive(kind);
  };
  const close = () => {
    pinned.current = false;
    setActive(null);
  };
  useLayoutEffect(() => {
    if (!open) {
      pinned.current = false;
      return;
    }
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const maxWidth = Math.max(1, document.documentElement.clientWidth - 16);
      const width = Math.min(kind === "triumph" ? 560 : 244, maxWidth);
      setPosition({
        left: Math.max(
          8,
          Math.min(
            r.left + r.width / 2 - width / 2,
            document.documentElement.clientWidth - width - 8,
          ),
        ),
        top: r.bottom,
        width,
        maxHeight: `calc(100dvh - ${String(r.bottom + 8)}px)`,
      });
    };
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        wrap.current?.contains(event.target) === false &&
        !inInspection(event.target)
      )
        setActive(null);
    };
    const leaveInspection = (event: PointerEvent) => {
      if (
        !pinned.current &&
        event.pointerType === "mouse" &&
        inInspection(event.relatedTarget)
      )
        outside(event);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        button.current?.focus({ preventScroll: true });
        setActive(null);
      }
    };
    place();
    globalThis.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("pointerover", leaveInspection);
    document.addEventListener("keydown", escape);
    return () => {
      globalThis.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("pointerover", leaveInspection);
      document.removeEventListener("keydown", escape);
    };
  }, [open, kind, setActive]);
  return (
    <div
      ref={wrap}
      className="track-pullout-wrap"
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") show();
      }}
      onPointerLeave={(e) => {
        if (
          open &&
          !pinned.current &&
          e.pointerType === "mouse" &&
          !e.currentTarget.contains(document.activeElement) &&
          !inInspection(e.relatedTarget)
        )
          close();
      }}
      onBlur={(e) => {
        if (
          open &&
          !pinned.current &&
          !e.currentTarget.contains(e.relatedTarget) &&
          !inInspection(e.relatedTarget)
        )
          close();
      }}
    >
      <button
        ref={button}
        className="resource-stat"
        type="button"
        data-stat={kind === "triumph" ? "star" : kind}
        aria-label={label + " · Show printed track"}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) show();
        }}
        onClick={() => {
          if (open && pinned.current) close();
          else {
            pinned.current = true;
            show();
          }
        }}
      >
        {children}
      </button>
      {open && (
        <div
          role="region"
          aria-label={kind + " track"}
          id={id}
          className={"ribbon-track-pullout track-" + kind}
          style={position}
        >
          <PrintedTrack kind={kind} state={state} />
          <span className="track-pullout-key">
            {state.players.map((p) => (
              <span key={p.seatIndex}>
                <i
                  aria-hidden="true"
                  style={{ background: FACTIONS[p.faction].colorHex }}
                />
                {p.displayName}
              </span>
            ))}
          </span>
          <span className="track-pullout-rule">{detail}</span>
        </div>
      )}
    </div>
  );
}
