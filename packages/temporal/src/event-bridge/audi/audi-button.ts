/** Hue Smart Button 3: a short press starts the Audi, a hold stops it. */
export const AUDI_BUTTON = "event.hue_smart_button_3_button_1";

const ENGINE_COMMANDS: Readonly<
  Record<string, { entityId: string; done: string; failed: string }>
> = {
  // Acts on release, not press, so that a hold never starts the engine first.
  short_release: {
    entityId: "button.s4_sedan_start_engine",
    done: "The engine is running.",
    failed:
      "The start was not confirmed. Check that the car is locked and the parking brake is set.",
  },
  long_press: {
    entityId: "button.s4_sedan_stop_engine",
    done: "The engine is off.",
    failed: "The stop was not confirmed. The engine may still be running.",
  },
};

const UNAVAILABLE_STATES = new Set(["unavailable", "unknown"]);

type ButtonTransition = {
  readonly oldState: string;
  readonly newState: string;
  readonly newAttributes?: Record<string, unknown> | undefined;
};

type AudiRest = {
  callService: (
    domain: string,
    service: string,
    data: Record<string, unknown>,
  ) => Promise<unknown>;
};

export async function handleAudiButton(
  rest: AudiRest,
  transition: ButtonTransition,
): Promise<void> {
  // A reconnect replays the last press; it must never start the engine.
  if (
    UNAVAILABLE_STATES.has(transition.oldState) ||
    UNAVAILABLE_STATES.has(transition.newState)
  ) {
    return;
  }
  const eventType = transition.newAttributes?.["event_type"];
  if (typeof eventType !== "string") return;
  const command = ENGINE_COMMANDS[eventType];
  if (command === undefined) return;

  let message = command.done;
  try {
    await rest.callService("button", "press", { entity_id: command.entityId });
  } catch (error: unknown) {
    console.error(`Audi command failed: ${command.entityId}`, error);
    message = command.failed;
  }
  await rest.callService("notify", "notify", { title: "Audi S4", message });
}
