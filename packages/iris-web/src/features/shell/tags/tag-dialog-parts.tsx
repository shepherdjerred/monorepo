import type { Tag } from "@shepherdjerred/iris-protocol/sessions";
import { Check, Pencil, Plus, Tag as TagIcon, Trash2, X } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { tagColorStyle } from "#src/features/shell/tags/sidebar-tags-bar.tsx";

export const CORE_TAG_SWATCHES: readonly {
  readonly name: string;
  readonly hex: string;
}[] = [
  { name: "Terracotta", hex: "#c2593a" },
  { name: "Amber", hex: "#c6862e" },
  { name: "Sage", hex: "#4b8a64" },
  { name: "Teal", hex: "#2f848c" },
  { name: "Cobalt", hex: "#3b6fd8" },
  { name: "Plum", hex: "#8055b8" },
  { name: "Rose", hex: "#c04d78" },
  { name: "Slate", hex: "#64748b" },
];

const EXTRA_TAG_SWATCHES: readonly {
  readonly name: string;
  readonly hex: string;
}[] = [
  { name: "Crimson", hex: "#b83b3b" },
  { name: "Tangerine", hex: "#d46a2c" },
  { name: "Ochre", hex: "#b59a2b" },
  { name: "Olive", hex: "#6a8a3d" },
  { name: "Emerald", hex: "#2b946a" },
  { name: "Cerulean", hex: "#2c82b8" },
  { name: "Indigo", hex: "#4f5bd5" },
  { name: "Violet", hex: "#9b59b6" },
  { name: "Berry", hex: "#b83b7a" },
  { name: "Charcoal", hex: "#4b5563" },
];

type SwatchStyle = CSSProperties & { readonly "--swatch-color": string };

export function TagColorPicker({
  color,
  onChange,
}: {
  readonly color: string;
  readonly onChange: (hex: string) => void;
}) {
  const lower = color.toLowerCase();
  const startsInExtra = EXTRA_TAG_SWATCHES.some((s) => s.hex === lower);
  const [showMore, setShowMore] = useState(startsInExtra);
  const swatches = showMore
    ? [...CORE_TAG_SWATCHES, ...EXTRA_TAG_SWATCHES]
    : CORE_TAG_SWATCHES;

  return (
    <div className="iris-tag-swatches-wrap">
      <div className="iris-tag-swatches" role="group" aria-label="Tag color">
        {swatches.map((swatch) => {
          const style: SwatchStyle = { "--swatch-color": swatch.hex };
          return (
            <button
              key={swatch.hex}
              type="button"
              className="iris-tag-swatch"
              style={style}
              aria-label={swatch.name}
              aria-pressed={lower === swatch.hex}
              data-iris-tooltip={swatch.name}
              onClick={() => {
                onChange(swatch.hex);
              }}
            />
          );
        })}
        <button
          type="button"
          className="iris-tag-more-colors-btn"
          aria-expanded={showMore}
          onClick={() => {
            setShowMore((prev) => !prev);
          }}
        >
          {showMore ? "Less" : "More colors"}
        </button>
      </div>
    </div>
  );
}

export function TagCreateForm({
  label,
  placeholder,
  submitLabel,
  defaultColor,
  pending,
  disabled = false,
  onSubmitTag,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly submitLabel: string;
  readonly defaultColor: string;
  readonly pending: boolean;
  readonly disabled?: boolean;
  readonly onSubmitTag: (input: {
    readonly name: string;
    readonly color: string;
  }) => void;
}) {
  const [name, setName] = useState("");
  const [color, setColor] = useState(defaultColor);
  const nameId = useId();

  return (
    <form
      className="iris-tag-form"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = name.trim();
        if (disabled || trimmed === "" || pending) return;
        onSubmitTag({ name: trimmed, color });
        setName("");
      }}
    >
      <label htmlFor={nameId} className="iris-ui-label">
        {label}
      </label>
      <div className="iris-tag-form-row">
        <input
          id={nameId}
          type="text"
          className="iris-ui-input"
          placeholder={placeholder}
          maxLength={40}
          value={name}
          disabled={pending}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <button
          type="submit"
          className="iris-btn iris-btn-primary iris-btn-sm"
          disabled={pending || name.trim() === ""}
        >
          <Plus size={13} aria-hidden="true" /> {submitLabel}
        </button>
      </div>
      <TagColorPicker color={color} onChange={setColor} />
    </form>
  );
}

export function TagRowItem({
  tag,
  pending,
  onUpdate,
  onDelete,
}: {
  readonly tag: Tag;
  readonly pending: boolean;
  readonly onUpdate: (input: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  }) => void;
  readonly onDelete: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState(tag.color);

  if (editing) {
    return (
      <li
        className="iris-tag-manage-row"
        style={{ flexDirection: "column", alignItems: "stretch" }}
      >
        <div className="iris-tag-form-row">
          <input
            type="text"
            className="iris-ui-input"
            aria-label={`Edit name for ${tag.name}`}
            maxLength={40}
            value={name}
            disabled={pending}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <button
            type="button"
            className="iris-btn iris-btn-primary iris-btn-sm"
            disabled={pending || name.trim() === ""}
            onClick={() => {
              onUpdate({ id: tag.id, name: name.trim(), color });
              setEditing(false);
            }}
          >
            <Check size={13} aria-hidden="true" /> Save
          </button>
          <button
            type="button"
            className="iris-icon-btn"
            aria-label="Cancel edit"
            onClick={() => {
              setName(tag.name);
              setColor(tag.color);
              setEditing(false);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <TagColorPicker color={color} onChange={setColor} />
      </li>
    );
  }

  return (
    <li className="iris-tag-manage-row">
      <span className="iris-tag-chip" style={tagColorStyle(tag.color)}>
        <TagIcon size={10} className="iris-tag-glyph" aria-hidden="true" />
        <span className="iris-tag-chip-label">{tag.name}</span>
      </span>
      <div className="iris-sidebar-tags-actions">
        <button
          type="button"
          className="iris-icon-btn"
          aria-label={`Edit tag ${tag.name}`}
          data-iris-tooltip="Edit tag"
          onClick={() => {
            setName(tag.name);
            setColor(tag.color);
            setEditing(true);
          }}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-icon-btn"
          aria-label={`Delete tag ${tag.name}`}
          data-iris-tooltip="Delete tag"
          disabled={pending}
          onClick={() => {
            onDelete(tag.id);
          }}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </div>
    </li>
  );
}
