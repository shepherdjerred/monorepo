import { Select } from "@shepherdjerred/storm-theme/react";
import type { MapSummary } from "#src/engine/livemap-contract.ts";
import {
  getStormWorldName,
  groupStormWorlds,
} from "#src/worlds/storm-worlds.ts";

/** The worlds under the shared menu: a row of buttons, or a list when narrow. */
export function WorldBar({
  maps,
  activeMapId,
  counts,
  onSwitchMap,
  onCopyServerIp,
}: {
  readonly maps: readonly MapSummary[];
  readonly activeMapId: string | null;
  readonly counts: ReadonlyMap<string, number>;
  readonly onSwitchMap: (mapId: string) => void;
  readonly onCopyServerIp: () => void;
}): React.JSX.Element {
  const sections = groupStormWorlds(maps);

  return (
    <div className="lmBar stormSiteSubNav">
      <nav className="lmWorlds" aria-label="Worlds">
        {sections
          .flatMap(({ worlds }) => worlds)
          .map(({ map }) => {
            const count = counts.get(map.id) ?? 0;
            return (
              <button
                key={map.id}
                type="button"
                className="lmBarButton"
                aria-current={map.id === activeMapId ? "true" : undefined}
                onClick={() => {
                  onSwitchMap(map.id);
                }}
              >
                {getStormWorldName(map.id, map.name)}
                {count === 0 ? null : (
                  <span className="lmCount">
                    {count}
                    <span className="stormVisuallyHidden"> online</span>
                  </span>
                )}
              </button>
            );
          })}
      </nav>
      {activeMapId === null ? null : (
        <div className="lmWorldSelect">
          <Select
            label="World"
            hideLabel
            width="190px"
            value={activeMapId}
            options={sections.map(({ group, worlds }) => ({
              label: group,
              options: worlds.map(({ map }) => {
                const count = counts.get(map.id);
                return {
                  value: map.id,
                  label: getStormWorldName(map.id, map.name),
                  ...(count !== undefined && {
                    detail: `${String(count)} online`,
                  }),
                };
              }),
            }))}
            onChange={onSwitchMap}
          />
        </div>
      )}
      <button
        type="button"
        className="lmBarButton lmCopyIp"
        onClick={onCopyServerIp}
      >
        Copy server IP
      </button>
    </div>
  );
}
