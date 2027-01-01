import { useMemo, type ReactNode } from "react";
import { FenceBlockShell } from "#src/markdown/fence-block-shell.tsx";
import { MapRenderer } from "#src/react/catalog-map.tsx";
import { parseMapSpecInput } from "#src/react/map-schema.ts";

export function MapBlock({
  code,
  streaming = false,
  isGeoJson = false,
}: {
  readonly code: string;
  readonly streaming?: boolean;
  readonly isGeoJson?: boolean;
}): ReactNode {
  const parsed = useMemo(
    () => (streaming ? null : parseMapSpecInput(code, isGeoJson)),
    [code, isGeoJson, streaming],
  );

  return (
    <FenceBlockShell
      kindLabel="Map"
      code={code}
      streaming={streaming}
      parsed={parsed}
      fallbackError="Could not render map."
      specTooltip="View map JSON"
      renderVisual={(spec, extraAction) => (
        <MapRenderer spec={spec} extraAction={extraAction} />
      )}
    />
  );
}
