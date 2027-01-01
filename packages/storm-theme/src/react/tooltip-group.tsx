import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { TooltipPopup } from "./tooltip-popup.tsx";

const MARK = "data-storm-mark";
const MARK_SELECTOR = `[${MARK}]`;

export type TooltipMark = {
  readonly [MARK]: "tooltip" | "silent";
  readonly "aria-label"?: string;
  readonly tabIndex: -1;
  readonly role?: "img";
};

/**
 * Props that make one element, HTML or SVG, a stop in the surrounding
 * `TooltipGroup`. The text is both the tooltip and the accessible name.
 *
 * `kind: "link"` is for links and buttons, which keep their own role. `silent`
 * is for marks that already show their text: they are stops without a tooltip,
 * and links among them are named by what they contain.
 */
export function tooltipMark(
  text: string,
  {
    kind = "image",
    silent = false,
  }: { readonly kind?: "image" | "link"; readonly silent?: boolean } = {},
): TooltipMark {
  return {
    [MARK]: silent ? "silent" : "tooltip",
    tabIndex: -1,
    ...(silent && kind === "link" ? {} : { "aria-label": text }),
    ...(kind === "image" ? { role: "img" } : {}),
  };
}

export type TooltipGroupProps = {
  /** Names the chart or map. */
  readonly label: string;
  readonly className?: string;
  readonly style?: CSSProperties;
  /** Contains elements spread with `tooltipMark(...)`, at any depth. */
  readonly children: ReactNode;
};

type Mark = HTMLElement | SVGElement;

function marksIn(root: Element): Mark[] {
  return [...root.querySelectorAll<Mark>(MARK_SELECTOR)];
}

function markAt(target: EventTarget): Mark | null {
  return target instanceof Element ? target.closest<Mark>(MARK_SELECTOR) : null;
}

/** Exactly one mark is in the tab order: `preferred`, or the present one. */
function setTabStop(root: Element, preferred?: Mark): void {
  const marks = marksIn(root);
  const stop =
    preferred ??
    marks.find((mark) => mark.getAttribute("tabindex") === "0") ??
    marks[0];
  for (const mark of marks) {
    const value = mark === stop ? "0" : "-1";
    if (mark.getAttribute("tabindex") !== value)
      mark.setAttribute("tabindex", value);
  }
}

function targetIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const mark = markAt(event.target);
  if (mark === null) return;
  const marks = marksIn(event.currentTarget);
  const next = targetIndex(event.key, marks.indexOf(mark), marks.length);
  if (next === null) return;
  event.preventDefault();
  marks[next]?.focus();
}

/**
 * One tooltip shared by many marks. The group is a single tab stop; arrow
 * keys, Home and End move focus between the marks in document order, so screen
 * readers announce each one. Hover and tap open the same tooltip.
 */
export function TooltipGroup({
  label,
  className,
  style,
  children,
}: TooltipGroupProps): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pointerType = useRef("");
  const [active, setActive] = useState<Mark | null>(null);

  function show(mark: Mark | null): void {
    clearTimeout(timer.current);
    setActive(mark?.getAttribute(MARK) === "tooltip" ? mark : null);
  }
  function showSoon(mark: Mark | null, delay: number): void {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      show(mark);
    }, delay);
  }

  const onMarksChanged = useEffectEvent(() => {
    if (root.current !== null) setTabStop(root.current);
    if (active !== null && !active.isConnected) show(null);
  });
  // Before paint, so the marks never show without their tab stop.
  useLayoutEffect(() => {
    const element = root.current;
    if (element === null) return;
    onMarksChanged();
    const observer = new MutationObserver(() => {
      onMarksChanged();
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      clearTimeout(timer.current);
    };
  }, []);

  function onFocus(event: FocusEvent<HTMLDivElement>): void {
    const mark = markAt(event.target);
    if (mark === null) return;
    setTabStop(event.currentTarget, mark);
    if (mark.matches(":focus-visible")) show(mark);
  }
  function onBlur(event: FocusEvent<HTMLDivElement>): void {
    if (!event.currentTarget.contains(event.relatedTarget)) show(null);
  }
  function onPointerOver(event: PointerEvent<HTMLDivElement>): void {
    if (event.pointerType === "touch") return;
    const mark = markAt(event.target);
    if (mark === null) {
      if (active === null) clearTimeout(timer.current);
      else showSoon(null, 140);
    } else if (mark === active) clearTimeout(timer.current);
    else showSoon(mark, active === null ? 120 : 0);
  }
  // Not pointerup: Base UI treats the rest of the tap as a press outside.
  function onClick(event: MouseEvent<HTMLDivElement>): void {
    if (pointerType.current !== "touch") return;
    const mark = markAt(event.target);
    // A tap on a link follows it.
    if (mark?.closest("a[href]") === null) show(mark);
  }

  return (
    <>
      <div
        ref={root}
        role="group"
        aria-label={label}
        aria-description="Use the arrow keys to read each value"
        className={className}
        style={style}
        onKeyDown={moveFocus}
        onFocus={onFocus}
        onBlur={onBlur}
        onPointerOver={onPointerOver}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch") showSoon(null, 140);
        }}
        onPointerDown={(event) => {
          pointerType.current = event.pointerType;
        }}
        onClick={onClick}
      >
        {children}
      </div>
      <BaseTooltip.Root
        open={active !== null}
        onOpenChange={(open) => {
          if (!open) show(null);
        }}
      >
        <TooltipPopup anchor={active}>
          <span
            onPointerEnter={() => {
              clearTimeout(timer.current);
            }}
            onPointerLeave={() => {
              showSoon(null, 140);
            }}
          >
            {active?.getAttribute("aria-label")}
          </span>
        </TooltipPopup>
      </BaseTooltip.Root>
    </>
  );
}
