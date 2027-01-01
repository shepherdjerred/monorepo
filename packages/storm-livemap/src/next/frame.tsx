import { Panel } from "@shepherdjerred/storm-theme/react";
import type { LiveMapEngine } from "#src/engine/livemap-contract.ts";
import { useEngineSnapshot } from "#src/engine/use-livemap.ts";
import { getStormWorldMeta } from "#src/worlds/storm-worlds.ts";

/**
 * The header takes its own row above the map. Everything in the stage floats
 * over the map, which stays usable around it.
 */
export function Frame({
  engine,
  mockPreview,
}: {
  readonly engine: LiveMapEngine;
  readonly mockPreview: boolean;
}): React.JSX.Element {
  const { activeMapId, engineVersion } = useEngineSnapshot(engine);

  return (
    <>
      <header className="lmHeader">
        <h1 className="lmTitle">LiveMap</h1>
        {activeMapId === null ? null : (
          <span>{getStormWorldMeta(activeMapId).label}</span>
        )}
        <a className="lmHeaderLink" href="./">
          Use the current design
        </a>
      </header>
      <main className="lmStage" data-mock-preview={mockPreview}>
        <aside className="lmPanels" aria-label="Map panels">
          <Panel title="About this map">
            <p className="lmText">
              Not an official Minecraft product. Not approved by or associated
              with Mojang or Microsoft.
            </p>
            <p className="lmText">
              Map drawn by{" "}
              <a className="lmLink" href="https://bluemap.bluecolored.de/">
                {engineVersion === null
                  ? "BlueMap"
                  : `BlueMap ${engineVersion}`}
              </a>
              .
            </p>
          </Panel>
        </aside>
      </main>
    </>
  );
}
