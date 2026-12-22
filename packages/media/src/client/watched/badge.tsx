import { CheckCircle2Icon, CheckIcon } from "lucide-react";
import type { ViewerWatch, WatchKind } from "#shared/watch-history/contract.ts";
import { classNames } from "#client/ui/class-names.ts";
import styles from "./badge.module.css";

const cx = classNames(styles);

function formatMonthYear(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/**
 * Formats the detailed watched summary line displayed on Title Detail pages:
 * - Movie: "You watched this · 3× · Last watched Mar 2024"
 * - Off-disk series: "You watched this · 62 episodes · Last watched Mar 2024 · Not currently on disk"
 */
export function formatWatchedDetail(
  watch: ViewerWatch,
  options: { kind: WatchKind; onDisk: boolean; locale?: string },
): string {
  const parts: string[] = ["You watched this"];
  if (options.kind === "series" && watch.episodesWatched > 0) {
    parts.push(
      `${String(watch.episodesWatched)} ${watch.episodesWatched === 1 ? "episode" : "episodes"}`,
    );
  } else if (watch.watchCount > 1) {
    parts.push(`${String(watch.watchCount)}×`);
  }
  const last = formatMonthYear(watch.lastWatchedAt, options.locale);
  if (last !== "") parts.push(`Last watched ${last}`);
  if (!options.onDisk) parts.push("Not currently on disk");
  return parts.join(" · ");
}

/** Compact "Watched" pill overlaid on poster cards in Discover and Search. */
export function WatchedCardBadge({ id }: { id?: string }) {
  return (
    <span className={cx("cardPill")} id={id}>
      <CheckIcon className={cx("icon")} aria-hidden="true" />
      Watched
    </span>
  );
}

/** Detailed "You watched this" indicator on Catalog and Library Title pages. */
export function WatchedBadge({
  watch,
  kind,
  onDisk,
}: {
  watch: ViewerWatch;
  kind: WatchKind;
  onDisk: boolean;
}) {
  return (
    <p className={cx("detailLine")}>
      <CheckCircle2Icon className={cx("detailIcon")} aria-hidden="true" />
      <span>{formatWatchedDetail(watch, { kind, onDisk })}</span>
    </p>
  );
}
