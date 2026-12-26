import { useState } from "react";
import {
  MuteFilterKindSchema,
  type MuteFilterDto,
  type MuteFilterKind,
} from "@shepherdjerred/orange/shared/types.ts";

export function MuteFiltersSection(props: {
  readonly filters: readonly MuteFilterDto[];
  readonly onAddFilter: (
    input: { readonly kind: MuteFilterKind; readonly pattern: string },
    onAdded: () => void,
  ) => void;
  readonly onRemoveFilter: (id: string) => void;
}) {
  const [muteKind, setMuteKind] = useState<MuteFilterKind>("DOMAIN");
  const [mutePattern, setMutePattern] = useState("");

  return (
    <section className="hn-block">
      <h2>Muted sites and words ({props.filters.length})</h2>
      <form
        className="hn-form-actions"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = mutePattern.trim();
          if (trimmed.length === 0) return;
          props.onAddFilter({ kind: muteKind, pattern: trimmed }, () => {
            setMutePattern("");
          });
        }}
      >
        <select
          aria-label="Mute filter type"
          value={muteKind}
          onChange={(e) => {
            setMuteKind(MuteFilterKindSchema.parse(e.target.value));
          }}
        >
          <option value="DOMAIN">Domain</option>
          <option value="KEYWORD">Title keyword</option>
        </select>
        <input
          type="text"
          aria-label="Mute filter pattern"
          placeholder={
            muteKind === "DOMAIN" ? "e.g. medium.com" : "e.g. crypto"
          }
          value={mutePattern}
          onChange={(e) => {
            setMutePattern(e.target.value);
          }}
        />
        <button type="submit" className="hn-btn">
          Add filter
        </button>
      </form>

      {props.filters.length === 0 ? (
        <p className="hn-hint">Nothing muted.</p>
      ) : (
        <ul className="hn-plain-list">
          {props.filters.map((f) => (
            <li key={f.id}>
              <span>
                <span className="hn-hint">{f.kind.toLowerCase()}</span>{" "}
                {f.pattern}
              </span>
              <button
                type="button"
                className="hn-btn"
                onClick={() => {
                  props.onRemoveFilter(f.id);
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
