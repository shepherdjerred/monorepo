import { useEffect, useRef, useState } from "react";
import { GameFactTooltip } from "#src/domain/tooltips/entity-tooltip.tsx";
import {
  GAME_FACT_ATTRIBUTE,
  GAME_FACT_NAME_ATTRIBUTE,
  parseGameFactTrigger,
  type GameFactTrigger,
} from "@scout-for-lol/data/game-facts/trigger.ts";

const TRIGGER_SELECTOR = `[${GAME_FACT_ATTRIBUTE}]`;

/** What a keyboard can already reach; anything else marked as a trigger is made reachable. */
const FOCUSABLE_SELECTOR =
  "a[href], button, input, select, textarea, summary, [tabindex]";

type Activation = {
  id: number;
  element: HTMLElement;
  trigger: GameFactTrigger;
  /** How the reader reached the element, to replay that into the new tooltip. */
  origin: "pointer" | "focus";
  pointerType: string;
};

function triggerElementOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(TRIGGER_SELECTOR)
    : null;
}

function readTrigger(element: HTMLElement): GameFactTrigger {
  const fact = element.getAttribute(GAME_FACT_ATTRIBUTE);
  if (fact === null) {
    throw new Error(`${GAME_FACT_ATTRIBUTE} vanished from a trigger`);
  }
  return parseGameFactTrigger(
    fact,
    element.getAttribute(GAME_FACT_NAME_ATTRIBUTE),
  );
}

/**
 * Tooltips for every element on the page marked with `data-game-fact`
 * (`gameFactAttributes` in the data package), from one script. It watches the
 * document for the pointer or focus arriving on a marked element, and mounts
 * one tooltip on it, so a page with hundreds of icons pays for one island and
 * the tooltip of one element. The page's HTML is the whole of the fallback:
 * without the script nothing opens and nothing is missing.
 *
 * Must sit inside a `GameFactProvider`. It renders no Scout block and no link
 * out, which is what a page without a viewer wants: the marked element is
 * already the link where one exists.
 */
export function DelegatedGameFactTooltips() {
  const [active, setActive] = useState<Activation | null>(null);
  const nextId = useRef(0);
  const current = useRef<HTMLElement | null>(null);
  /** The element whose tooltip has mounted and is listening to it. */
  const ready = useRef<HTMLElement | null>(null);
  /** An element tapped before its tooltip was listening; its click is replayed. */
  const pendingClick = useRef<HTMLElement | null>(null);

  useEffect(() => {
    for (const element of document.querySelectorAll<HTMLElement>(
      TRIGGER_SELECTOR,
    )) {
      if (!element.matches(FOCUSABLE_SELECTOR)) element.tabIndex = 0;
      // The open tooltip marks its element as having a popup, which a bare
      // inline span has no role to carry; as a trigger it is a button.
      if (element instanceof HTMLSpanElement && !element.hasAttribute("role")) {
        element.setAttribute("role", "button");
      }
    }

    const abort = new AbortController();
    const activate = (
      target: EventTarget | null,
      origin: Activation["origin"],
      pointerType: string,
    ) => {
      const element = triggerElementOf(target);
      if (element === null || element === current.current) return;
      current.current = element;
      nextId.current += 1;
      setActive({
        id: nextId.current,
        element,
        trigger: readTrigger(element),
        origin,
        pointerType,
      });
    };
    document.addEventListener(
      "pointerover",
      (event) => {
        activate(event.target, "pointer", event.pointerType);
      },
      { signal: abort.signal },
    );
    document.addEventListener(
      "focusin",
      (event) => {
        activate(event.target, "focus", "keyboard");
      },
      { signal: abort.signal },
    );
    // On a phone the tap that reaches an element is also the one that should
    // open it, and its click lands before the tooltip has mounted. Hold that
    // click back, mount the tooltip, and send the click to it.
    document.addEventListener(
      "click",
      (event) => {
        if (!event.isTrusted) return;
        const element = triggerElementOf(event.target);
        if (element === null || element === ready.current) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        pendingClick.current = element;
        activate(
          element,
          "pointer",
          event instanceof PointerEvent ? event.pointerType : "mouse",
        );
      },
      { capture: true, signal: abort.signal },
    );
    // Tabbing away dismisses the tooltip at once, unless focus is moving into
    // its layer or the pointer is still on the element; the grace period is
    // for a pointer travelling from the element into the layer.
    document.addEventListener(
      "focusout",
      (event) => {
        const element = current.current;
        if (element === null || event.target !== element) return;
        const next = event.relatedTarget;
        if (next instanceof Element && next.closest('[role="dialog"]') !== null)
          return;
        if (element.matches(":hover")) return;
        current.current = null;
        ready.current = null;
        setActive(null);
      },
      { signal: abort.signal },
    );
    return () => {
      abort.abort();
    };
  }, []);

  // The tooltip mounts after the pointer or focus arrived, so it replays the
  // arrival into the element it has just started listening to.
  useEffect(() => {
    if (active === null) return;
    const { element, origin, pointerType } = active;
    if (origin === "pointer" && element.matches(":hover")) {
      element.dispatchEvent(new PointerEvent("pointerenter", { pointerType }));
    }
    if (origin === "focus" && document.activeElement === element) {
      element.dispatchEvent(new FocusEvent("focus"));
    }
    if (pointerType === "touch") {
      element.dispatchEvent(new PointerEvent("pointerdown", { pointerType }));
    }
    ready.current = element;
    if (pendingClick.current === element) {
      pendingClick.current = null;
      element.click();
    }
  }, [active]);

  if (active === null) return null;
  const { element, trigger } = active;
  return (
    <GameFactTooltip
      key={active.id}
      kind={trigger.kind}
      factKey={trigger.key}
      label={trigger.name}
      triggerElement={element}
      // A link keeps being a link on a phone: the first tap shows the layer,
      // the second follows it. Anything else opens the bottom sheet.
      presentation={element instanceof HTMLAnchorElement ? "popover" : "auto"}
    />
  );
}
