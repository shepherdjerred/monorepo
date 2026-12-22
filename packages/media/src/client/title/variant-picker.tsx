import { useId } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { MediaUser } from "#shared/contract.ts";
import {
  CatalogVariantSuggestionsResponseSchema,
  UpgradeLockResponseSchema,
  formatPlexEditionTag,
  sanitizePlexEditionLabel,
  type VariantSuggestion,
} from "#shared/variants/contract.ts";
import { queryClient, readApi, writeApi } from "#client/api.ts";
import { classNames } from "#client/ui/class-names.ts";
import styles from "./variant-picker.module.css";

const cx = classNames(styles);

export type VariantPickerProps = {
  kind: "movie" | "series";
  tmdbId: number | null;
  title: string;
  year?: number | null | undefined;
  variant: string;
  plexEditionLabel: string;
  disabled?: boolean | undefined;
  onVariantChange: (variant: string) => void;
  onPlexEditionLabelChange: (label: string) => void;
};

function buildVariantsQueryPath(
  kind: "movie" | "series",
  tmdbId: number,
  title: string,
  year: number | null | undefined,
): string {
  const params = new URLSearchParams();
  if (title.trim().length > 0) params.set("title", title.trim());
  if (year !== null && year !== undefined) params.set("year", String(year));
  const query = params.toString();
  const suffix = query.length > 0 ? `?${query}` : "";
  return `/catalog/${kind}/${String(tmdbId)}/variants${suffix}`;
}

function SuggestionChips({
  suggestions,
  variant,
  disabled,
  onSelect,
}: {
  suggestions: readonly VariantSuggestion[];
  variant: string;
  disabled: boolean;
  onSelect: (suggestion: VariantSuggestion) => void;
}) {
  if (suggestions.length === 0) return null;
  const active = variant.trim().toLowerCase();
  return (
    <div>
      <p className={cx("label")}>Available on trackers</p>
      <div
        className={cx("chips")}
        role="group"
        aria-label="Available on trackers"
      >
        {suggestions.map((suggestion) => {
          const pressed = active === suggestion.label.toLowerCase();
          const tooltip = `${suggestion.sampleTitle} (${suggestion.trackers.join(", ")})`;
          return (
            <button
              key={suggestion.label}
              type="button"
              className={cx("chip")}
              aria-pressed={pressed}
              title={tooltip}
              disabled={disabled}
              onClick={() => {
                onSelect(suggestion);
              }}
            >
              <span>{suggestion.label}</span>
              <span className={cx("chipCount")}>{suggestion.releaseCount}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Reusable variant selector for both Movies & TV. Lazily loads tracker-grounded
 * suggestions when mounted and always allows freeform plaintext entry.
 */
export function VariantPicker({
  kind,
  tmdbId,
  title,
  year,
  variant,
  plexEditionLabel,
  disabled = false,
  onVariantChange,
  onPlexEditionLabelChange,
}: VariantPickerProps) {
  const inputId = useId();
  const editionId = useId();
  const suggestions = useQuery({
    queryKey: ["catalog-variants", kind, tmdbId],
    enabled: tmdbId !== null,
    staleTime: 60_000,
    queryFn: () =>
      readApi(
        buildVariantsQueryPath(kind, tmdbId ?? 0, title, year),
        CatalogVariantSuggestionsResponseSchema,
      ),
  });
  const trimmedVariant = variant.trim();
  const effectiveEdition =
    plexEditionLabel.trim().length > 0
      ? plexEditionLabel
      : (sanitizePlexEditionLabel(trimmedVariant) ?? "");
  const editionTagPreview = formatPlexEditionTag(effectiveEdition);

  function handleChipSelect(suggestion: VariantSuggestion) {
    if (trimmedVariant.toLowerCase() === suggestion.label.toLowerCase()) {
      onVariantChange("");
      if (kind === "movie") onPlexEditionLabelChange("");
      return;
    }
    onVariantChange(suggestion.label);
    if (kind === "movie") {
      onPlexEditionLabelChange(
        suggestion.plexEditionLabel ??
          sanitizePlexEditionLabel(suggestion.label) ??
          "",
      );
    }
  }

  return (
    <fieldset
      className={cx("picker")}
      style={{ border: 0, margin: 0, padding: 0 }}
    >
      <legend className={cx("label")}>Variant or edition (optional)</legend>
      {suggestions.isPending && tmdbId !== null && (
        <p className={cx("preview")}>Checking trackers for available cuts…</p>
      )}
      {suggestions.data !== undefined && (
        <SuggestionChips
          suggestions={suggestions.data.suggestions}
          variant={variant}
          disabled={disabled}
          onSelect={handleChipSelect}
        />
      )}
      <div>
        <label className={cx("label")} htmlFor={inputId}>
          Custom variant (optional)
        </label>
        <input
          id={inputId}
          type="text"
          className={cx("input")}
          value={variant}
          maxLength={200}
          disabled={disabled}
          placeholder="e.g. Peacock Superfan episodes, Director's Cut, IMAX..."
          onChange={(event) => {
            onVariantChange(event.target.value);
          }}
        />
      </div>
      {kind === "movie" && trimmedVariant.length > 0 && (
        <div className={cx("editionBox")}>
          <label className={cx("label")} htmlFor={editionId}>
            Plex edition label (optional)
          </label>
          <input
            id={editionId}
            type="text"
            className={cx("input")}
            value={plexEditionLabel}
            maxLength={120}
            disabled={disabled}
            placeholder={
              sanitizePlexEditionLabel(trimmedVariant) ?? "Final Cut"
            }
            onChange={(event) => {
              onPlexEditionLabelChange(event.target.value);
            }}
          />
          {editionTagPreview.length > 0 && (
            <p className={cx("preview")}>
              Plex tag preview: <code>{editionTagPreview.trim()}</code>
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
}

/** Displays the active variant and optional Plex edition tag on Title Detail. */
export function VariantBadge({
  variant,
  plexEditionLabel,
}: {
  variant: string | null;
  plexEditionLabel?: string | null | undefined;
}) {
  if (variant === null || variant.trim().length === 0) return null;
  const tag = formatPlexEditionTag(plexEditionLabel).trim();
  return (
    <div className={cx("badgeRow")}>
      <span className={cx("variantBadge")}>
        Variant: {variant}
        {tag.length > 0 ? ` · ${tag}` : ""}
      </span>
    </div>
  );
}

/** Owner-only control to lock or unlock automatic TRaSH quality upgrades. */
export function UpgradeLockToggle({
  user,
  mediaId,
  upgradeLocked,
  disabled = false,
}: {
  user: MediaUser;
  mediaId: string;
  upgradeLocked: boolean;
  disabled?: boolean | undefined;
}) {
  const mutation = useMutation({
    mutationFn: (nextLocked: boolean) =>
      writeApi({
        actorId: user.id,
        path: `/media/${encodeURIComponent(mediaId)}/upgrade-lock`,
        method: "PATCH",
        body: { upgradeLocked: nextLocked },
        schema: UpgradeLockResponseSchema,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["media", mediaId] });
    },
  });
  if (user.role !== "owner") return null;
  return (
    <div className={cx("lockRow")}>
      <label className={cx("lockLabel")}>
        <input
          type="checkbox"
          checked={upgradeLocked}
          disabled={disabled || mutation.isPending}
          onChange={(event) => {
            mutation.mutate(event.target.checked);
          }}
        />
        <span>Upgrade lock</span>
      </label>
      <p className={cx("lockHint")}>
        {upgradeLocked
          ? "Automatic upgrades are locked for this copy."
          : "Automatic quality upgrades are allowed."}
      </p>
      {mutation.error !== null && (
        <p className={cx("lockError")} role="alert">
          {mutation.error.message}
        </p>
      )}
    </div>
  );
}
