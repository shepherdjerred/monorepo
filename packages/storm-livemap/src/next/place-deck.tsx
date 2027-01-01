import { ChevronLeft, ChevronRight, Link2, ScanSearch, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import type { MarkerItem } from "#src/engine/livemap-contract.ts";
import { centre } from "#src/next/centre.ts";
import { readFacts } from "#src/next/find.ts";
import { cleanMarkerLabel } from "#src/worlds/search.ts";

/** The places to swipe between, and the one to start at. */
export type Deck = {
  /** When it was opened. Opening another place starts a new deck. */
  readonly opened: number;
  readonly mapId: string | null;
  readonly title: string;
  readonly places: readonly MarkerItem[];
  readonly first: number;
};

/** A swipe has ended when the cards have been still for this long. */
const SETTLED_MS = 120;

const middleOf = (element: HTMLElement) =>
  element.offsetLeft + element.offsetWidth / 2;

function CardButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="lmCardButton"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function moveTo(card: Element | null, behavior: ScrollBehavior): void {
  if (card instanceof HTMLElement) {
    centre(card, behavior);
    card.querySelector("h2")?.focus({ preventScroll: true });
  }
}

function startAt(card: HTMLElement | null): void {
  moveTo(card, "instant");
}

/** Cards along the bottom of a phone. The map goes to the one in the middle. */
export function PlaceDeck({
  deck,
  onGoTo,
  onZoomIn,
  onCopyLink,
  onClose,
}: {
  readonly deck: Deck;
  readonly onGoTo: (place: MarkerItem) => void;
  readonly onZoomIn: (place: MarkerItem) => void;
  readonly onCopyLink: () => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const track = useRef<HTMLUListElement>(null);
  const current = useRef(deck.first);
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { places } = deck;

  const settle = () => {
    const list = track.current;
    // The deck may have closed since.
    if (list === null) {
      return;
    }
    const middle = list.scrollLeft + list.clientWidth / 2;
    const distances = [...list.children].map((card) =>
      card instanceof HTMLElement ? Math.abs(middleOf(card) - middle) : 0,
    );
    const index = distances.indexOf(Math.min(...distances));
    const place = places[index];
    if (place !== undefined && index !== current.current) {
      current.current = index;
      onGoTo(place);
    }
  };
  const step = (index: number) => {
    moveTo(
      track.current?.children.item(index) ?? null,
      globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    );
  };

  return (
    <ul
      ref={track}
      className="lmDeck"
      aria-label={deck.title}
      onScroll={() => {
        clearTimeout(settling.current);
        settling.current = setTimeout(settle, SETTLED_MS);
      }}
    >
      {places.map((place, index) => (
        <li
          key={place.id}
          ref={index === deck.first ? startAt : null}
          className="lmCard"
        >
          <div className="lmCardTitle stormSiteBlockHeader">
            <h2 className="lmCardName" tabIndex={-1}>
              {cleanMarkerLabel(place.label)}
            </h2>
            {places.length === 1 ? null : (
              <>
                <CardButton
                  label="Previous"
                  disabled={index === 0}
                  onClick={() => {
                    step(index - 1);
                  }}
                >
                  <ChevronLeft size={18} aria-hidden="true" />
                </CardButton>
                <CardButton
                  label="Next"
                  disabled={index === places.length - 1}
                  onClick={() => {
                    step(index + 1);
                  }}
                >
                  <ChevronRight size={18} aria-hidden="true" />
                </CardButton>
              </>
            )}
            <CardButton label="Close" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </CardButton>
          </div>
          <dl className="lmFacts">
            {[
              ...readFacts(place),
              {
                label: "Coordinates",
                value: `${String(Math.round(place.position.x))}, ${String(Math.round(place.position.z))}`,
              },
            ].map(({ label, value }) => (
              <div key={label} className="lmFact">
                <dt className="lmFactLabel lmMuted">{label}</dt>
                <dd className="lmFactValue">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="lmCardActions">
            <button
              type="button"
              className="lmButton lmButtonPrimary"
              onClick={() => {
                onZoomIn(place);
              }}
            >
              <ScanSearch size={18} aria-hidden="true" />
              Zoom in
            </button>
            <button type="button" className="lmButton" onClick={onCopyLink}>
              <Link2 size={18} aria-hidden="true" />
              Copy link
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}
