import { ChevronRight } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "#src/components/overlays/popover.tsx";
import { ChampionFace } from "#src/domain/profile/champion-face.tsx";
import {
  filterMatchupOptions,
  resolveMatchupSubmission,
} from "#src/domain/profile/matchup-picker-model.ts";
import { cn } from "#src/lib/cn.ts";

export type MatchupPickerOption = {
  id: number;
  name: string;
  href: string;
  /** Optional secondary line in the dropdown, e.g. "58.4% · 89 games". */
  detail?: string | undefined;
};

export type MatchupPickerProps = {
  /** Champion whose page this picker sits on, e.g. "Ahri". */
  championName: string;
  /** Selectable opponents in preferred display order (most played first). */
  opponents: readonly MatchupPickerOption[];
  /** Called when an opponent is chosen from the combobox or Compare button. */
  onSelect?: ((option: MatchupPickerOption) => void) | undefined;
  /** Custom link renderer for quick-pick chips (e.g. React Router Link). */
  renderLink?:
    | ((props: {
        href: string;
        className: string;
        children: ReactNode;
      }) => ReactNode)
    | undefined;
  /** Quick-pick chips shown under the input. Set to 0 to omit them. */
  quickPickCount?: number | undefined;
  placeholder?: string | undefined;
  className?: string | undefined;
};

function defaultNavigate(option: MatchupPickerOption): void {
  globalThis.location.assign(option.href);
}

function defaultRenderLink(props: {
  href: string;
  className: string;
  children: ReactNode;
}): ReactNode {
  return (
    <a href={props.href} className={props.className}>
      {props.children}
    </a>
  );
}

function MatchupQuickPicks(props: {
  picks: readonly MatchupPickerOption[];
  renderLink: NonNullable<MatchupPickerProps["renderLink"]>;
}) {
  if (props.picks.length === 0) return null;
  return (
    <div className="scout-matchup-picker__quick" aria-label="Popular matchups">
      <span className="scout-matchup-picker__quick-label">Popular:</span>
      {props.picks.map((option) => (
        <span key={option.id} className="scout-matchup-picker__quick-item">
          {props.renderLink({
            href: option.href,
            className: "scout-chip scout-matchup-picker__chip",
            children: (
              <>
                <ChampionFace
                  champion={option.id}
                  size={26}
                  alt=""
                  className="scout-chip__lane"
                />
                <span>{option.name}</span>
              </>
            ),
          })}
        </span>
      ))}
    </div>
  );
}

function MatchupOptionList(props: {
  championName: string;
  listId: string;
  options: readonly MatchupPickerOption[];
  activeIndex: number;
  optionId: (option: MatchupPickerOption) => string;
  onHover: (index: number) => void;
  onChoose: (option: MatchupPickerOption) => void;
}) {
  return (
    <div
      id={props.listId}
      role="listbox"
      aria-label={`${props.championName} opponents`}
      className="scout-combobox__list"
    >
      {props.options.length === 0 ? (
        <div className="scout-matchup-picker__empty">No matching opponent</div>
      ) : (
        props.options.map((option, index) => (
          <button
            key={option.id}
            type="button"
            id={props.optionId(option)}
            role="option"
            tabIndex={-1}
            aria-selected={index === props.activeIndex}
            className="scout-combobox__option scout-matchup-picker__option"
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onMouseEnter={() => {
              props.onHover(index);
            }}
            onClick={() => {
              props.onChoose(option);
            }}
          >
            <ChampionFace champion={option.id} size={26} alt="" />
            <span className="scout-matchup-picker__option-name">
              {option.name}
            </span>
            {option.detail === undefined ? null : (
              <span className="scout-matchup-picker__option-detail">
                {option.detail}
              </span>
            )}
            <ChevronRight
              size={15}
              aria-hidden="true"
              className="scout-matchup-picker__option-arrow"
            />
          </button>
        ))
      )}
    </div>
  );
}

/**
 * Hero matchup launcher: a searchable "<Champion> vs." combobox with a Compare
 * submit action and popular opponent quick-pick chips. The dropdown renders in
 * a Radix Popover portal so it is never clipped by a hero panel's overflow mask.
 */
export function MatchupPicker(props: MatchupPickerProps) {
  const {
    championName,
    opponents,
    onSelect = defaultNavigate,
    renderLink = defaultRenderLink,
    quickPickCount = 4,
    placeholder = "Pick an opponent…",
    className,
  } = props;

  const inputId = useId();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  const filtered = useMemo(
    () => filterMatchupOptions(opponents, query),
    [opponents, query],
  );
  const quickPicks = useMemo(
    () => opponents.slice(0, Math.max(0, quickPickCount)),
    [opponents, quickPickCount],
  );

  const showPopover = open && (filtered.length > 0 || query.trim().length > 0);
  const signature = useMemo(
    () => filtered.map((item) => item.id.toString()).join(","),
    [filtered],
  );
  const defaultIndex = filtered.length > 0 ? 0 : -1;
  const [activeState, setActiveState] = useState<{
    key: string;
    index: number;
    explicit: boolean;
  }>({ key: signature, index: defaultIndex, explicit: false });
  const activeIndex =
    activeState.key === signature ? activeState.index : defaultIndex;
  const hasExplicitHighlight =
    activeState.key === signature && activeState.explicit;
  const setActiveIndex = (next: number | ((current: number) => number)) => {
    setActiveState((prev) => {
      const current = prev.key === signature ? prev.index : defaultIndex;
      return {
        key: signature,
        index: typeof next === "function" ? next(current) : next,
        explicit: true,
      };
    });
  };

  const activeOption = filtered[activeIndex];
  const optionId = (option: MatchupPickerOption): string =>
    `${listId}-opt-${option.id.toString()}`;
  const activeOptionId =
    showPopover && activeOption !== undefined
      ? optionId(activeOption)
      : undefined;

  useEffect(() => {
    if (activeOptionId === undefined) return;
    document
      .querySelector(`#${CSS.escape(activeOptionId)}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeOptionId]);

  if (opponents.length === 0) return null;

  function choose(option: MatchupPickerOption): void {
    setQuery(option.name);
    setOpen(false);
    onSelect(option);
  }

  function handleSubmit(event: SyntheticEvent<HTMLFormElement>): void {
    event.preventDefault();
    const highlighted =
      showPopover || hasExplicitHighlight ? activeOption : undefined;
    const target = resolveMatchupSubmission(opponents, query, highlighted);
    if (target !== undefined) {
      choose(target);
      return;
    }
    setOpen(true);
    inputRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActiveIndex((index) => Math.min(index + 1, filtered.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      setActiveState({ key: signature, index: defaultIndex, explicit: false });
      setOpen(false);
    } else if (
      showPopover &&
      activeOption !== undefined &&
      event.key === "Enter"
    ) {
      event.preventDefault();
      choose(activeOption);
    }
  }

  function handleBlur(event: FocusEvent<HTMLInputElement>): void {
    const nextFocus = event.relatedTarget;
    if (
      nextFocus instanceof Node &&
      contentRef.current?.contains(nextFocus) === true
    ) {
      return;
    }
    setOpen(false);
  }

  return (
    <div className={cn("scout-matchup-picker", className)}>
      <form className="scout-matchup-picker__form" onSubmit={handleSubmit}>
        <label htmlFor={inputId} className="scout-matchup-picker__label">
          {championName} vs.
        </label>
        <Popover open={showPopover} onOpenChange={setOpen}>
          <PopoverAnchor asChild>
            <input
              ref={inputRef}
              id={inputId}
              name="opponent"
              type="search"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={showPopover}
              aria-controls={listId}
              aria-activedescendant={activeOptionId}
              autoComplete="off"
              placeholder={placeholder}
              value={query}
              className="scout-matchup-picker__input"
              onChange={(event) => {
                setQuery(event.currentTarget.value);
                setOpen(true);
              }}
              onFocus={() => {
                setOpen(true);
              }}
              onClick={() => {
                setOpen(true);
              }}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
            />
          </PopoverAnchor>
          <PopoverContent
            ref={contentRef}
            role="region"
            aria-label={`${championName} opponents`}
            className="scout-combobox__content scout-matchup-picker__popover"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
            }}
            onEscapeKeyDown={() => {
              setActiveState({
                key: signature,
                index: defaultIndex,
                explicit: false,
              });
            }}
          >
            <MatchupOptionList
              championName={championName}
              listId={listId}
              options={filtered}
              activeIndex={activeIndex}
              optionId={optionId}
              onHover={(index) => {
                setActiveIndex(index);
              }}
              onChoose={choose}
            />
          </PopoverContent>
        </Popover>
        <button
          type="submit"
          className="scout-chip scout-chip--go scout-matchup-picker__submit"
        >
          <span>Compare</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </form>
      <MatchupQuickPicks picks={quickPicks} renderLink={renderLink} />
    </div>
  );
}
