import { useMemo, useLayoutEffect, useRef } from "react";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

type CameraPort<Pose> = {
  read: () => Pose;
  restore: (pose: Pose) => void;
  initial: () => void;
};

/** The live and historical boards can unmount independently while a projection loads. */
export function useBoardCameraMemory<Pose>(
  state: ViewerGameState,
  poses: Map<string, Pose>,
) {
  const scope = JSON.stringify([
    location.pathname,
    state.viewerSeat,
    state.phase === "auction",
  ]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const replaying = useUiSelector((s) => s.context.replaySeq !== null);
  const memory = useMemo(() => {
    let port: CameraPort<Pose> | null = null;
    let current: string | null = null;
    const save = () => {
      if (port && current !== null) poses.set(current, port.read());
    };
    const sync = () => {
      if (!port) return;
      const base = scopeRef.current;
      const live = base + "-live",
        replay = base + "-replay";
      const isReplay = uiStore.getSnapshot().context.replaySeq !== null;
      const next = isReplay ? replay : live;
      if (next === current) return;
      save();
      current = next;
      const saved = poses.get(next) ?? (isReplay ? poses.get(live) : undefined);
      if (!isReplay) poses.delete(replay);
      if (saved === undefined) port.initial();
      else port.restore(saved);
    };
    return {
      sync,
      attach: (camera: CameraPort<Pose>) => {
        port = camera;
        sync();
      },
      detach: () => {
        save();
        current = null;
        port = null;
      },
    };
  }, [poses]);
  useLayoutEffect(() => {
    memory.sync();
  }, [memory, scope, replaying]);
  return memory;
}
