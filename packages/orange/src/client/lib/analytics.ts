type OrangeAnalyticsEventMap = {
  readonly "orange:feed_viewed": {
    readonly feed: string;
    readonly page: number;
  };
  readonly "orange:chrono_viewed": {
    readonly filter: string;
  };
  readonly "orange:login_completed": {
    readonly method: "password" | "cookie";
  };
  readonly "orange:keyboard_shortcut": {
    readonly key: string;
  };
  readonly "orange:filter_changed": {
    readonly category: string;
    readonly action: string;
    readonly threshold: string;
  };
  readonly "orange:filter_hidden_toggled": {
    readonly shown: boolean;
  };
  readonly "orange:custom_category_saved": {
    readonly created: boolean;
  };
  readonly "orange:custom_category_deleted": Record<string, never>;
  readonly "orange:folder_saved": {
    readonly created: boolean;
    readonly pinned: boolean;
  };
  readonly "orange:folder_deleted": Record<string, never>;
  readonly "orange:folder_viewed": {
    readonly sort: string;
  };
  readonly "orange:mirror_opened": {
    readonly kind: string;
  };
};

export function trackOrangeEvent<K extends keyof OrangeAnalyticsEventMap>(
  event: K,
  properties: OrangeAnalyticsEventMap[K],
): void {
  try {
    const candidate: unknown = Reflect.get(globalThis, "sjAnalytics");
    if (typeof candidate !== "object" || candidate === null) return;
    const capture: unknown = Reflect.get(candidate, "capture");
    if (typeof capture !== "function") return;
    Reflect.apply(capture, candidate, [event, properties]);
  } catch {
    // Analytics must never interrupt user interaction.
  }
}
