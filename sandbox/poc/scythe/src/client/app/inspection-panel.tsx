import { useRef, useLayoutEffect, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { LockKeyhole } from "lucide-react";
import {
  InspectionTerms,
  InspectionTermsContext,
  LinkedTerm,
  titleLinks,
} from "./inspection-terms.tsx";
import { positionInspection } from "./inspection-position.ts";
import { inspectionHost } from "./inspection-host.ts";
import type { InspectionEntry, InspectionLevel } from "./inspection.tsx";

export function InspectionPanel({
  level,
  child,
  depth,
  chainId,
  pinned,
  hidden,
  onClose,
  onLink,
  onLeave,
}: {
  level: InspectionLevel;
  child: InspectionLevel | undefined;
  depth: number;
  chainId: string;
  pinned: boolean;
  hidden: boolean;
  onClose: () => void;
  onLink: (
    entry: InspectionEntry,
    anchor: HTMLElement,
    explicit: boolean,
    keyboard?: boolean,
  ) => void;
  onLeave: (anchor: Element) => void;
}): ReactElement {
  const panel = useRef<HTMLElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const { entry, anchor, explicit, cursor } = level;
  const detail = entry.previewText ?? entry.detail ?? "";
  const id = depth === 0 ? chainId : chainId + "-" + String(depth);
  const headingId = hidden ? undefined : id + "-heading";
  const region = hidden
    ? { hidden }
    : { id, "data-depth": depth, "data-inspection-chain": chainId };
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || hidden) return;
    const place = () => {
      positionInspection(anchor, el, cursor);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    const dialog = el.closest("dialog");
    if (dialog) observer.observe(dialog);
    globalThis.addEventListener("resize", place);
    let frame = 0,
      previous = "";
    const follow = () => {
      const rect = anchor?.getBoundingClientRect();
      const key = [rect?.left, rect?.top, rect?.width, rect?.height].join("/");
      if (key !== previous) {
        previous = key;
        place();
      }
      frame = requestAnimationFrame(follow);
    };
    if (!cursor) frame = requestAnimationFrame(follow);
    return () => {
      observer.disconnect();
      globalThis.removeEventListener("resize", place);
      cancelAnimationFrame(frame);
    };
  }, [anchor, hidden, cursor]);
  useLayoutEffect(() => {
    if (explicit) heading.current?.focus({ preventScroll: true });
  }, [explicit, entry]);
  const thumbnail = entry.cardFace === undefined ? entry.imageUrl : undefined;
  return createPortal(
    <InspectionTermsContext.Provider
      value={{
        childAnchor: child?.anchor ?? null,
        childId: chainId + "-" + String(depth + 1),
        open: onLink,
        leave: onLeave,
      }}
    >
      <section
        ref={panel}
        role="dialog"
        {...region}
        aria-labelledby={headingId}
        data-locked={pinned}
        className="scythe-inspection"
      >
        <header>
          {thumbnail !== undefined && (
            <img className="inspection-thumb" src={thumbnail} alt="" />
          )}
          <h3 tabIndex={-1} ref={heading} id={headingId}>
            <InspectionTerms
              text={entry.title}
              links={titleLinks(detail, entry.links)}
              icons={thumbnail === undefined}
            />
          </h3>
          <LockKeyhole
            className="inspection-lock"
            aria-label="Details locked"
            aria-hidden={!pinned}
            size={10}
          />
        </header>
        <p>
          <InspectionTerms text={detail} links={entry.links} />
        </p>
        {entry.items !== undefined && entry.items.length > 0 && (
          <ul className="inspection-items" aria-label="Tile contents">
            {entry.items.map((item) => (
              <li key={item.title}>
                <LinkedTerm entry={item} text={item.title} />
              </li>
            ))}
          </ul>
        )}
        {entry.actions?.map((action) => (
          <button
            className="inspection-action"
            type="button"
            key={action.label}
            onClick={() => {
              onClose();
              action.run();
            }}
          >
            {action.label}
          </button>
        ))}
      </section>
    </InspectionTermsContext.Provider>,
    inspectionHost(anchor),
  );
}
