import { Panel } from "@shepherdjerred/storm-theme/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { LiveMapEngine } from "#src/engine/livemap-contract.ts";
import { readMockPlayersIn } from "#src/engine/mock-fixtures.ts";
import {
  readPlayersIn,
  type ReadPlayersIn,
} from "#src/engine/use-world-players.ts";
import { Frame } from "#src/next/frame.tsx";

export function NextApp({
  engine,
  searchSlot,
  mockPreview = false,
  webGlSupported = true,
  readPlayers = mockPreview ? readMockPlayersIn : readPlayersIn,
}: {
  readonly engine: LiveMapEngine;
  readonly searchSlot: HTMLElement;
  readonly mockPreview?: boolean;
  readonly webGlSupported?: boolean;
  readonly readPlayers?: ReadPlayersIn;
}): React.JSX.Element {
  const [queryClient] = useState(() => new QueryClient());
  return webGlSupported ? (
    <QueryClientProvider client={queryClient}>
      <Frame
        engine={engine}
        mockPreview={mockPreview}
        searchSlot={searchSlot}
        readPlayersIn={readPlayers}
      />
    </QueryClientProvider>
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
