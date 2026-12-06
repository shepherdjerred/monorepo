import { createContext, useContext, useRef, type ReactElement } from "react";
import {
  InspectTrigger,
  useInspection,
  type InspectionEntry,
} from "./inspection.tsx";
import { isAccessibleActivation } from "./inspection-hold.ts";
import { IllustratedText } from "./inspection-icons.tsx";

export const InspectionTermsContext = createContext<{
  childId: string;
  childAnchor: Element | null;
  open: (
    entry: InspectionEntry,
    anchor: HTMLElement,
    explicit: boolean,
    keyboard?: boolean,
  ) => void;
  leave: (anchor: Element) => void;
} | null>(null);

export function LinkedTerm({
  entry,
  text,
  icons = true,
}: {
  entry: InspectionEntry;
  text: string;
  icons?: boolean;
}): ReactElement {
  const nav = useContext(InspectionTermsContext);
  const ui = useInspection();
  const ref = useRef<HTMLButtonElement>(null);
  if (!nav)
    return (
      <InspectTrigger entry={entry} className="inspection-term">
        {text}
      </InspectTrigger>
    );
  const expanded = !!nav.childAnchor && nav.childAnchor === ref.current;
  return (
    <button
      type="button"
      className="inspection-term"
      ref={ref}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls={expanded ? nav.childId : undefined}
      onPointerDown={(e) => {
        ui.hold(e, (anchor) => {
          nav.open(entry, anchor, true);
        });
      }}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse") nav.open(entry, e.currentTarget, false);
      }}
      onPointerLeave={(e) => {
        nav.leave(e.currentTarget);
      }}
      onFocus={(e) => {
        nav.open(entry, e.currentTarget, false, true);
      }}
      onBlur={(e) => {
        nav.leave(e.currentTarget);
      }}
      onClick={(e) => {
        if (isAccessibleActivation(e.nativeEvent))
          nav.open(entry, e.currentTarget, true);
      }}
    >
      {icons ? <IllustratedText text={text} /> : text}
    </button>
  );
}

function findTerm(text: string, term: string): number {
  let from = 0;
  while (from < text.length) {
    const index = text.indexOf(term, from);
    if (index === -1) return -1;
    const before = text[index - 1] ?? "",
      after = text[index + term.length] ?? "";
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after))
      return index;
    from = index + 1;
  }
  return -1;
}

export function titleLinks(
  detail: string,
  links: readonly InspectionEntry[] = [],
): InspectionEntry[] {
  const lower = detail.toLowerCase();
  return links.filter((entry) =>
    [entry.title, ...(entry.terms ?? [])].every(
      (term) => !term || findTerm(lower, term.toLowerCase()) === -1,
    ),
  );
}

export function InspectionTerms({
  text,
  links = [],
  icons = true,
}: {
  text: string;
  links?: readonly InspectionEntry[] | undefined;
  icons?: boolean;
}): ReactElement {
  const inPanel = useContext(InspectionTermsContext) !== null && icons;
  const words = (part: string) =>
    inPanel ? (
      <IllustratedText key={"text-" + String(cursor)} text={part} />
    ) : (
      part
    );
  const lower = text.toLowerCase();
  const matches = links
    .flatMap((entry) =>
      [entry.title, ...(entry.terms ?? [])]
        .filter((label) => label.length > 0)
        .map((label) => ({
          entry,
          index: findTerm(lower, label.toLowerCase()),
          length: label.length,
        }))
        .filter((hit) => hit.index >= 0),
    )
    .sort((a, b) => a.index - b.index || b.length - a.length);
  const parts: (string | ReactElement)[] = [];
  const used = new Set<InspectionEntry>();
  let cursor = 0;
  for (const { entry, index, length } of matches) {
    if (index < cursor || used.has(entry)) continue;
    used.add(entry);
    parts.push(
      words(text.slice(cursor, index)),
      <LinkedTerm
        key={index}
        entry={entry}
        icons={inPanel}
        text={text.slice(index, index + length)}
      />,
    );
    cursor = index + length;
  }
  return (
    <>
      {parts}
      {words(text.slice(cursor))}
    </>
  );
}
