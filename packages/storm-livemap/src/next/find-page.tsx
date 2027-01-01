import { Search } from "lucide-react";
import {
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { centre } from "#src/next/centre.ts";
import {
  ActionRow,
  choose,
  FoundRow,
  keyOf,
  PlaceRow,
  Worlds,
  type Chosen,
} from "#src/next/find-rows.tsx";
import {
  find,
  isTownLayer,
  SCOPES,
  type Findable,
  type Scope,
} from "#src/next/find.ts";
import {
  FoundLayers,
  LayersList,
  layerWords,
} from "#src/next/layers-panel.tsx";

function onKeyboard(listener: () => void): () => void {
  const view = globalThis.visualViewport;
  view?.addEventListener("resize", listener);
  return () => {
    view?.removeEventListener("resize", listener);
  };
}

/** How much of the page the phone's keyboard covers. */
function keyboardHeight(): number {
  const { innerHeight, visualViewport } = globalThis;
  return Math.max(
    0,
    Math.round(innerHeight - (visualViewport?.height ?? innerHeight)),
  );
}

/** Keeps the chosen filter in sight. */
function showChip(chip: HTMLElement | null): void {
  if (chip !== null) {
    centre(chip);
  }
}

export type FindPageProps = Findable &
  Chosen & {
    readonly scope: Scope;
    readonly activeMapId: string | null;
    readonly worldName: string;
    readonly counts: ReadonlyMap<string, number>;
    readonly dialogRef: RefObject<HTMLDialogElement | null>;
    readonly onChangeScope: (scope: Scope) => void;
    readonly onToggleLayer: (setId: string, visible: boolean) => void;
    readonly onClosed: () => void;
    /** These come from the parts the desktop panels use. */
    readonly playersList: ReactNode;
    readonly settings: ReactNode;
    readonly about: ReactNode;
    readonly toast: ReactNode;
  };

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <section>
      <h2 className="lmSectionTitle stormSiteBlockHeader">{title}</h2>
      {children}
    </section>
  );
}

/** What a filter shows before anything is typed. */
function Browse(props: FindPageProps): React.JSX.Element {
  const { scope, actions, worldName } = props;
  const actionsIn = (wanted: readonly Scope[]) => (
    <ul className="lmRows">
      {actions
        .filter((action) => wanted.includes(action.scope))
        .map((action) => (
          <ActionRow key={action.id} action={action} />
        ))}
    </ul>
  );
  const towns = props.layers
    .filter((layer) => isTownLayer(layer))
    .flatMap(({ markers }) => markers.filter(({ listed }) => listed));
  switch (scope) {
    case "all":
      return (
        <>
          <Section title="Online now">{props.playersList}</Section>
          <Section title="Worlds">
            <Worlds {...props} />
          </Section>
          <Section title="Things to do">
            {actionsIn(["all", "view", "share"])}
          </Section>
          <Section title="About this map">{props.about}</Section>
        </>
      );
    case "worlds":
      return (
        <Section title="Worlds">
          <Worlds {...props} />
        </Section>
      );
    case "players":
      return <Section title="Online now">{props.playersList}</Section>;
    case "towns":
      return (
        <Section title={`Towns in ${worldName}`}>
          {towns.length === 0 ? (
            <p className="lmNote">This world has no towns.</p>
          ) : (
            <ul className="lmRows">
              {towns.map((place) => (
                <PlaceRow
                  key={place.id}
                  place={place}
                  onChoose={props.onOpenPlace}
                />
              ))}
            </ul>
          )}
        </Section>
      );
    case "layers":
      return (
        <Section title={`Layers in ${worldName}`}>
          <LayersList {...props} onGoTo={props.onOpenPlace} />
        </Section>
      );
    case "view":
      return <Section title="View">{props.settings}</Section>;
    case "share":
      return <Section title="Share">{actionsIn(["share"])}</Section>;
  }
}

/** The search, over the whole screen, with filters to browse without typing. */
export function FindPage(props: FindPageProps): React.JSX.Element {
  const { scope, dialogRef, layers } = props;
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [openedWith] = useState(scope);
  const keyboard = useSyncExternalStore(onKeyboard, keyboardHeight);
  const style: CSSProperties & Record<"--lm-keyboard", string> = {
    "--lm-keyboard": `${String(keyboard)}px`,
  };

  const wanted = query.trim().toLowerCase();
  const found = find(query, scope, props);
  const foundLayers =
    wanted !== "" && (scope === "all" || scope === "layers")
      ? layers.filter((layer) => layerWords(layer).includes(wanted))
      : [];
  const [first] = found;

  const open = useCallback(
    (dialog: HTMLDialogElement | null) => {
      dialogRef.current = dialog;
      dialog?.showModal();
      const chip = dialog?.querySelector<HTMLElement>(
        ".lmChip[aria-pressed=true]",
      );
      if (chip !== null && chip !== undefined) {
        centre(chip);
        // The keyboard would cover most of what a filter shows.
        if (openedWith !== "all") {
          chip.focus();
        }
      }
    },
    [dialogRef, openedWith],
  );

  return (
    <dialog
      ref={open}
      className="lmFind"
      style={style}
      aria-label="Search the map"
      onClose={props.onClosed}
    >
      <form
        role="search"
        className="lmFindBar"
        onSubmit={(event) => {
          event.preventDefault();
          if (first === undefined) {
            input.current?.blur();
          } else {
            choose(first, props);
          }
        }}
      >
        <label className="lmFindField">
          <Search className="lmFindIcon" size={18} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            className="lmInput"
            aria-label="Search everything"
            placeholder="Player, town or action"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="lmButton"
          onClick={() => {
            dialogRef.current?.close();
          }}
        >
          Done
        </button>
      </form>
      <div className="lmChips" role="group" aria-label="Show">
        {SCOPES.map(({ scope: other, label }) => (
          <button
            key={other}
            ref={other === scope ? showChip : null}
            type="button"
            className="lmChip"
            aria-pressed={other === scope}
            onClick={() => {
              props.onChangeScope(other);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div key={scope} className="lmFindBody">
        {wanted === "" ? (
          <Browse {...props} />
        ) : (
          <>
            <ul className="lmRows">
              {found.map((entry) => (
                <FoundRow key={keyOf(entry)} found={entry} on={props} />
              ))}
            </ul>
            {foundLayers.length === 0 ? null : (
              <Section title="Layers">
                <FoundLayers
                  layers={foundLayers}
                  onToggleLayer={props.onToggleLayer}
                  onGoTo={props.onOpenPlace}
                />
              </Section>
            )}
          </>
        )}
        <p className="lmNote" role="status">
          {wanted !== "" && found.length + foundLayers.length === 0
            ? `Nothing found for “${query.trim()}” in this world.`
            : ""}
        </p>
      </div>
      {props.toast}
    </dialog>
  );
}
