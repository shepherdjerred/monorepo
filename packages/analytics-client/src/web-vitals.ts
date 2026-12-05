export type WebVitalsSnapshot = {
  readonly $web_vitals_LCP_value?: number | undefined;
  readonly $web_vitals_INP_value?: number | undefined;
  readonly $web_vitals_CLS_value?: number | undefined;
  readonly $web_vitals_FCP_value?: number | undefined;
};

export type PerformanceObserverLike = {
  observe: (options: Record<string, unknown>) => void;
  disconnect: () => void;
};

export type PerformanceObserverConstructorLike = new (
  callback: (list: { getEntries: () => readonly PerformanceEntry[] }) => void,
) => PerformanceObserverLike;

export type WebVitalsEnv = {
  readonly PerformanceObserver?: PerformanceObserverConstructorLike | undefined;
};

export type WebVitalsCollector = {
  snapshot: () => WebVitalsSnapshot;
  hasValues: () => boolean;
  disconnect: () => void;
};

function readNumberProperty(target: object, key: string): number | undefined {
  const value: unknown = Reflect.get(target, key);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function readBooleanProperty(target: object, key: string): boolean {
  return Reflect.get(target, key) === true;
}

function computeInpFromInteractions(
  interactions: ReadonlyMap<number, number>,
): number | undefined {
  if (interactions.size === 0) {
    return undefined;
  }
  const durations = [...interactions.values()].sort((a, b) => b - a);
  const index = Math.min(
    durations.length - 1,
    Math.floor(durations.length / 50),
  );
  return durations[index];
}

/**
 * Collects Core Web Vitals (`LCP`, `INP`, `CLS`, `FCP`) using native
 * `PerformanceObserver` with zero external dependencies.
 */
export function createWebVitalsCollector(
  env: WebVitalsEnv = {},
): WebVitalsCollector {
  const observerCtor =
    env.PerformanceObserver ??
    (typeof PerformanceObserver === "undefined"
      ? undefined
      : PerformanceObserver);

  const observers: PerformanceObserverLike[] = [];
  let lcpValue: number | undefined;
  let fcpValue: number | undefined;
  let clsMaxValue = 0;
  let clsObserved = false;
  let clsSessionValue = 0;
  let clsSessionFirstTs = 0;
  let clsSessionLastTs = 0;
  const inpInteractions = new Map<number, number>();

  function safeObserve(
    options: Record<string, unknown>,
    onEntries: (entries: readonly PerformanceEntry[]) => void,
  ): boolean {
    if (observerCtor === undefined) {
      return false;
    }
    try {
      const observer = new observerCtor((list) => {
        onEntries(list.getEntries());
      });
      observer.observe(options);
      observers.push(observer);
      return true;
    } catch {
      return false;
    }
  }

  safeObserve({ type: "paint", buffered: true }, (entries) => {
    for (const entry of entries) {
      if (fcpValue === undefined && entry.name === "first-contentful-paint") {
        fcpValue = Math.round(entry.startTime);
      }
    }
  });

  safeObserve(
    { type: "largest-contentful-paint", buffered: true },
    (entries) => {
      const last = entries.at(-1);
      if (last !== undefined) {
        lcpValue = Math.round(last.startTime);
      }
    },
  );

  safeObserve({ type: "layout-shift", buffered: true }, (entries) => {
    for (const entry of entries) {
      if (readBooleanProperty(entry, "hadRecentInput")) {
        continue;
      }
      const value = readNumberProperty(entry, "value");
      if (value === undefined) {
        continue;
      }
      clsObserved = true;
      const startTime = entry.startTime;
      const withinGap =
        clsSessionValue > 0 &&
        startTime - clsSessionLastTs < 1000 &&
        startTime - clsSessionFirstTs < 5000;
      if (withinGap) {
        clsSessionValue += value;
        clsSessionLastTs = startTime;
      } else {
        clsSessionValue = value;
        clsSessionFirstTs = startTime;
        clsSessionLastTs = startTime;
      }
      if (clsSessionValue > clsMaxValue) {
        clsMaxValue = clsSessionValue;
      }
    }
  });

  function handleInpEntries(entries: readonly PerformanceEntry[]): void {
    for (const entry of entries) {
      const interactionId = readNumberProperty(entry, "interactionId");
      if (interactionId === undefined || interactionId <= 0) {
        continue;
      }
      const duration = Math.round(entry.duration);
      const existing = inpInteractions.get(interactionId) ?? 0;
      if (duration > existing) {
        inpInteractions.set(interactionId, duration);
      }
    }
  }

  const inpAttached = safeObserve(
    { type: "event", buffered: true, durationThreshold: 40 },
    handleInpEntries,
  );

  if (!inpAttached) {
    safeObserve({ type: "event", buffered: true }, handleInpEntries);
  }

  function snapshot(): WebVitalsSnapshot {
    const inpValue = computeInpFromInteractions(inpInteractions);
    return {
      ...(lcpValue === undefined ? {} : { $web_vitals_LCP_value: lcpValue }),
      ...(inpValue === undefined ? {} : { $web_vitals_INP_value: inpValue }),
      ...(clsObserved
        ? { $web_vitals_CLS_value: Math.round(clsMaxValue * 10_000) / 10_000 }
        : {}),
      ...(fcpValue === undefined ? {} : { $web_vitals_FCP_value: fcpValue }),
    };
  }

  return {
    snapshot,
    hasValues: () => {
      const current = snapshot();
      return Object.keys(current).length > 0;
    },
    disconnect: () => {
      for (const observer of observers) {
        try {
          observer.disconnect();
        } catch {
          // Ignore observer teardown errors.
        }
      }
      observers.length = 0;
    },
  };
}
