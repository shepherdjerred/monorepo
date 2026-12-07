export type TurnNotificationPayload = {
  readonly gameId: string;
  readonly inviteCode: string;
  readonly event:
    | "game_started"
    | "turn_changed"
    | "combat_bid_needed"
    | "game_finished";
  readonly activeSeats: readonly number[];
  readonly roundNumber: number;
  readonly seq: number;
};

export type ScytheNotifier = {
  readonly notify: (payload: TurnNotificationPayload) => Promise<void> | void;
};

export function createNoopNotifier(): ScytheNotifier {
  return {
    notify() {
      // No-op when external notifications are disabled.
    },
  };
}

export function createWebhookNotifier(
  webhookUrl: string,
  options?: { readonly fetchFn?: typeof fetch },
): ScytheNotifier {
  const fetchFn = options?.fetchFn ?? fetch;
  return {
    async notify(payload) {
      try {
        await fetchFn(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        console.error(
          JSON.stringify({
            message: "scythe_notification_failed",
            gameId: payload.gameId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    },
  };
}

export function createDefaultNotifier(): ScytheNotifier {
  const webhookUrl = Bun.env["SCYTHE_WEBHOOK_URL"]?.trim();
  return webhookUrl !== undefined && webhookUrl.length > 0
    ? createWebhookNotifier(webhookUrl)
    : createNoopNotifier();
}
