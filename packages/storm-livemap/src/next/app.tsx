import { Panel } from "@shepherdjerred/storm-theme/react";
import type { LiveMapEngine } from "#src/engine/livemap-contract.ts";
import { Frame } from "#src/next/frame.tsx";

export function NextApp({
  engine,
  mockPreview = false,
  webGlSupported = true,
}: {
  readonly engine: LiveMapEngine;
  readonly mockPreview?: boolean;
  readonly webGlSupported?: boolean;
}): React.JSX.Element {
  return webGlSupported ? (
    <Frame engine={engine} mockPreview={mockPreview} />
  ) : (
    <NoWebGl />
  );
}

function NoWebGl(): React.JSX.Element {
  return (
    <main className="lmNoWebGl">
      <Panel title="LiveMap can't run in this browser">
        <p className="lmText">
          The map needs WebGL2, which this browser doesn&apos;t have or has
          turned off. Try updating the browser or turning on hardware
          acceleration.
        </p>
        <a className="lmLink" href="https://docs.ts-mc.net/survival/livemap/">
          LiveMap guide
        </a>
      </Panel>
    </main>
  );
}
