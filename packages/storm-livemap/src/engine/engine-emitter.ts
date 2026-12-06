import type { CameraPose } from "#src/engine/bluemap-contract.ts";

export type AlertLevel = "info" | "warning" | "error";
export type AlertListener = (message: string, level: AlertLevel) => void;

export class EngineEmitter {
  private readonly stateListeners = new Set<() => void>();
  private readonly cameraListeners = new Set<(pose: CameraPose) => void>();
  private readonly alertListeners = new Set<AlertListener>();

  subscribe(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onCameraFrame(
    listener: (pose: CameraPose) => void,
    initialPose: CameraPose,
  ): () => void {
    this.cameraListeners.add(listener);
    listener(initialPose);
    return () => {
      this.cameraListeners.delete(listener);
    };
  }

  onAlert(listener: AlertListener): () => void {
    this.alertListeners.add(listener);
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  emitState(): void {
    for (const listener of this.stateListeners) {
      listener();
    }
  }

  emitCamera(pose: CameraPose): void {
    for (const listener of this.cameraListeners) {
      listener(pose);
    }
  }

  emitAlert(message: string, level: AlertLevel): void {
    for (const listener of this.alertListeners) {
      listener(message, level);
    }
  }

  clear(): void {
    this.stateListeners.clear();
    this.cameraListeners.clear();
    this.alertListeners.clear();
  }
}
