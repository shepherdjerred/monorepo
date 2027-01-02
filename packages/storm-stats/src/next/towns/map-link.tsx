import type { ReactNode } from "react";
import type { Settlement } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { buildLiveMapUrl } from "@shepherdjerred/storm-stats/shared/format/format.ts";

/** Opens the LiveMap on the town's land; nothing for a town without any. */
export function MapLink({
  town,
  className,
  children,
}: {
  readonly town: Settlement;
  readonly className?: string;
  /** Must say "LiveMap", which the link's accessible name keeps. */
  readonly children: string;
}): ReactNode {
  const { name, world, landMiddle } = town;
  if (world === null || landMiddle === null) return null;
  return (
    <a
      className={className}
      href={buildLiveMapUrl(world, landMiddle.x, landMiddle.z)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${children}: ${name}`}
    >
      {children}
    </a>
  );
}
