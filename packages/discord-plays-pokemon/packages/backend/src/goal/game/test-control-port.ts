import type { CommandInput } from "#src/game/command/command-input.ts";
import type { GameObservationV2 } from "./game-observation.ts";

export class StubGameControlPort {
  readonly presses: CommandInput[] = [];
  private current: GameObservationV2;
  private readonly afterPress: GameObservationV2[];

  constructor(
    initial: GameObservationV2,
    afterPress: readonly GameObservationV2[] = [],
  ) {
    this.current = initial;
    this.afterPress = [...afterPress];
  }

  observe(): GameObservationV2 {
    return this.current;
  }

  renderFrame(): Uint8Array {
    return new Uint8Array(4);
  }

  press(command: CommandInput): Promise<void> {
    this.presses.push(command);
    const next = this.afterPress.shift();
    if (next !== undefined) this.current = next;
    return Promise.resolve();
  }

  async waitFrames(frames: number): Promise<void> {
    await Promise.resolve(frames);
  }
}
