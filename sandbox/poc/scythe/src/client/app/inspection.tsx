import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { InspectionPanel } from "./inspection-panel.tsx";
import { ArtViewer } from "./art-viewer.tsx";
import { useInspectionDeparture } from "./inspection-departure.ts";
import {
  isAccessibleActivation,
  useInspectionHold,
} from "./inspection-hold.ts";
import type { InspectionPoint } from "./inspection-position.ts";
import {
  InspectionDwellRing,
  useInspectionDwell,
  useInspectionPointer,
} from "./inspection-dwell.tsx";
import "#client/styles/inspection.css";

export type InspectionEntry = {
  readonly title: string;
  readonly detail?: string;
  readonly imageUrl?: string;
  readonly cardFace?: ReactElement;
  readonly previewText?: string;
  readonly terms?: readonly string[];
  readonly links?: readonly InspectionEntry[];
  readonly items?: readonly InspectionEntry[];
  readonly actions?: readonly {
    readonly label: string;
    readonly run: () => void;
  }[];
};
type Inspection = {
  hold: ReturnType<typeof useInspectionHold>;
  inspect: (entry: InspectionEntry, anchor?: Element | null) => void;
  close: () => void;
  preview: (
    entry: InspectionEntry,
    anchor: Element,
    keyboard?: boolean,
  ) => void;
  leave: (anchor: Element) => void;
  exit: () => void;
  anchor: Element | null;
  id: string;
};
const Context = createContext<Inspection | null>(null);
export type InspectionLevel = {
  entry: InspectionEntry;
  anchor: Element | null;
  explicit: boolean;
  cursor?: InspectionPoint;
};

export function useInspection(): Inspection {
  const value = useContext(Context);
  if (value === null) throw new Error("InspectionProvider is required");
  return value;
}

export function InspectionProvider({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  const id = useId();
  const [locked, setLocked] = useState<readonly InspectionLevel[]>([]);
  const clearLocked = useCallback(() => {
    setLocked([]);
  }, []);
  const pointer = useInspectionPointer();
  const departure = useInspectionDeparture(id, locked[0], pointer, clearLocked);
  const hold = useInspectionHold();
  const { preview, start, cancel } = useInspectionDwell(pointer);
  const returning = useRef<Element | null>(null);
  const stack = preview ? [...locked.slice(0, preview.depth), preview] : locked;
  // Keep the DOM anchors of locked descendants alive while previewing a sibling.
  const panels = preview ? [...locked, preview] : locked;
  const root = stack[0]?.anchor ?? null;

  const dismiss = (depth: number) => {
    cancel();
    if (depth === preview?.depth) return;
    const level = locked[depth];
    setLocked(locked.slice(0, depth));
    if (
      level?.explicit === true &&
      level.anchor instanceof HTMLElement &&
      level.anchor.isConnected
    ) {
      returning.current = level.anchor;
      level.anchor.focus({ preventScroll: true });
      returning.current = null;
    }
  };

  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (stack.length === 0) {
        cancel();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss(stack.length - 1);
    };
    const outside = (event: PointerEvent) => {
      if (locked.length === 0 || !(event.target instanceof Element)) return;
      if (
        event.target.closest<HTMLElement>("[data-inspection-chain]")?.dataset[
          "inspectionChain"
        ] !== id &&
        root?.contains(event.target) !== true
      )
        setLocked([]);
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  });
  useLayoutEffect(() => {
    if (!root) return;
    const check = () => {
      const dialog = root.closest("dialog");
      if (!root.isConnected || (dialog && !dialog.open)) {
        cancel();
        setLocked([]);
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => {
      observer.disconnect();
    };
  }, [root, cancel]);

  const reveal = (depth: number, level: InspectionLevel, keyboard = false) => {
    const { entry, anchor, explicit } = level;
    const commit = (selected: InspectionLevel) => {
      setLocked((current) =>
        current[depth - 1] === locked[depth - 1]
          ? [...current.slice(0, depth), selected]
          : current,
      );
    };
    if (explicit) {
      cancel();
      commit(level);
      return;
    }
    if (!anchor || returning.current === anchor) return;
    if (depth === 0 && !keyboard) departure.current?.(anchor);
    if (
      locked[depth]?.anchor === anchor &&
      locked[depth].entry.title === entry.title
    ) {
      cancel();
      return;
    }
    start({ ...level, anchor, depth, keyboard }, commit);
  };
  return (
    <Context.Provider
      value={{
        id,
        hold,
        close: () => {
          cancel();
          setLocked([]);
        },
        exit: () => {
          cancel();
        },
        leave: (anchor) => {
          cancel(anchor);
          if (anchor === root) departure.current?.(null);
        },
        anchor: root,
        inspect: (entry, anchor = null) => {
          reveal(0, { entry, anchor, explicit: true });
        },
        preview: (entry, anchor, keyboard = false) => {
          reveal(0, { entry, anchor, explicit: false }, keyboard);
        },
      }}
    >
      {children}
      {panels.map((level, index) => {
        const transient = preview !== null && level === preview;
        const depth = transient ? preview.depth : index;
        return (
          <InspectionPanel
            key={transient ? "preview" : depth}
            chainId={id}
            level={level}
            depth={depth}
            child={stack[depth + 1]}
            pinned={!transient}
            hidden={!transient && preview !== null && depth >= preview.depth}
            onClose={() => {
              dismiss(0);
            }}
            onLeave={cancel}
            onLink={(entry, anchor, explicit, keyboard) => {
              reveal(depth + 1, { entry, anchor, explicit }, keyboard);
            }}
          />
        );
      })}
      {preview && !preview.keyboard && (
        <InspectionDwellRing preview={preview} pointer={pointer} />
      )}
    </Context.Provider>
  );
}

export function InspectTrigger({
  entry,
  children,
  ...props
}: { entry: InspectionEntry; children: ReactNode } & Omit<
  HTMLAttributes<HTMLElement>,
  "onClick"
>): ReactElement {
  const ui = useInspection();
  const target = useRef<HTMLElement | null>(null);
  const [viewing, setViewing] = useState(false);
  const face = entry.cardFace;
  const Tag = face ? "button" : "span";
  const expanded = !!ui.anchor && ui.anchor === target.current;
  return (
    <>
      <Tag
        {...props}
        ref={(el) => {
          target.current = el;
        }}
        {...(face
          ? { type: "button" as const, "aria-haspopup": "dialog" as const }
          : {
              role: props.role ?? "term",
              tabIndex: 0,
              "aria-keyshortcuts": "Enter Space",
              "aria-details": expanded ? ui.id : undefined,
            })}
        data-inspectable=""
        onPointerDown={(e) => {
          ui.hold(e, (anchor) => {
            ui.inspect(entry, anchor);
          });
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== "touch") ui.preview(entry, e.currentTarget);
        }}
        onPointerLeave={ui.exit}
        onFocus={(e) => {
          ui.preview(entry, e.currentTarget, true);
        }}
        onBlur={ui.exit}
        onKeyDown={(e) => {
          if (!face && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            ui.inspect(entry, e.currentTarget);
          }
        }}
        onClick={(e) => {
          if (face) {
            ui.close();
            setViewing(true);
          } else if (isAccessibleActivation(e.nativeEvent))
            ui.inspect(entry, e.currentTarget);
        }}
      >
        {children}
      </Tag>
      {viewing && face && (
        <ArtViewer
          title={entry.title}
          face={face}
          onClose={() => {
            setViewing(false);
          }}
        />
      )}
    </>
  );
}
