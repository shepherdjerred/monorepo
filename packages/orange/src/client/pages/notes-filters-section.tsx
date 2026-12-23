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
    <section className="hn-section-card">
      <h2>Domain &amp; Keyword Mute Filters ({props.filters.length})</h2>
      <form
        style={{
          display: "flex",
          gap: "8px",
          flexWrap: "wrap",
          marginBottom: "10px",
        }}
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
        <button type="submit" className="hn-btn hn-btn-primary">
          Add filter
        </button>
      </form>

      {props.filters.length === 0 ? (
        <p style={{ color: "var(--hn-ink-meta)", fontSize: "12.5px" }}>
          No domain or keyword mute filters configured.
        </p>
      ) : (
        <ul className="hn-story-list">
          {props.filters.map((f) => (
            <li
              key={f.id}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "4px 2px",
                borderBottom: "1px solid var(--hn-border)",
              }}
            >
              <span>
                <strong style={{ fontFamily: "var(--hn-font-mono)" }}>
                  [{f.kind.toLowerCase()}]
                </strong>{" "}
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
