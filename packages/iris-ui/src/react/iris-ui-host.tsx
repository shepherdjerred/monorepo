import type { UiWidgetPart } from "@shepherdjerred/iris-protocol/messages";
import type {
  UiHostAction,
  UiNode,
} from "@shepherdjerred/iris-protocol/ui-nodes";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { renderControlNode } from "#src/react/catalog-controls.tsx";
import { renderDataNode } from "#src/react/catalog-data.tsx";
import { renderLayoutNode } from "#src/react/catalog-layout.tsx";
import { renderSvgNode } from "#src/react/catalog-svg.tsx";
import type { UiRenderContext } from "#src/react/node-props.ts";
import {
  WidgetExpandDialog,
  WidgetToolbar,
} from "#src/react/widget-chrome.tsx";
import {
  IrisSandboxHost,
  type SandboxPlaybackStatus,
  type SandboxRenderOutcome,
} from "#src/sandbox/sandbox-host.ts";

let sharedSandboxHost: IrisSandboxHost | null = null;
let sharedSandboxWorkerUrl: string | undefined;

function getSandboxHost(workerUrl?: string): IrisSandboxHost {
  if (sharedSandboxHost !== null && sharedSandboxWorkerUrl === workerUrl) {
    return sharedSandboxHost;
  }
  sharedSandboxHost?.dispose();
  sharedSandboxWorkerUrl = workerUrl;
  sharedSandboxHost = new IrisSandboxHost(
    workerUrl === undefined ? {} : { workerUrl },
  );
  return sharedSandboxHost;
}

function readDocumentEnvironment(): {
  readonly theme: "light" | "dark";
  readonly reducedMotion: boolean;
} {
  if (
    typeof document === "undefined" ||
    typeof globalThis.matchMedia !== "function"
  ) {
    return { theme: "light", reducedMotion: false };
  }
  const meta = document
    .querySelector('meta[name="color-scheme"]')
    ?.getAttribute("content");
  const prefersDark = globalThis.matchMedia(
    "(prefers-color-scheme: dark)",
  ).matches;
  const theme =
    meta === "dark" || (meta !== "light" && prefersDark) ? "dark" : "light";
  const reducedMotion = globalThis.matchMedia(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  return { theme, reducedMotion };
}

function renderUiNodeTree(
  item: UiNode | string,
  index: number,
  widgetScopeId: string,
  dispatchEvent: UiRenderContext["dispatchEvent"],
): ReactNode {
  if (typeof item === "string") return item;

  const ctx: UiRenderContext = {
    widgetScopeId,
    renderNode: (child, childIdx) =>
      renderUiNodeTree(child, childIdx, widgetScopeId, dispatchEvent),
    dispatchEvent,
  };

  const rendered =
    renderLayoutNode(item, ctx) ??
    renderControlNode(item, ctx) ??
    renderDataNode(item, ctx) ??
    renderSvgNode(item, ctx);

  return <Fragment key={`${item.id}-${String(index)}`}>{rendered}</Fragment>;
}

function useElementVisible(ref: RefObject<HTMLElement | null>): boolean {
  const [isVisible, setIsVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        setIsVisible(entries[0]?.isIntersecting ?? true);
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [ref]);
  return isVisible;
}

function useSandboxPlaybackLoop(options: {
  readonly playback: SandboxPlaybackStatus;
  readonly isVisible: boolean;
  readonly slotId: string;
  readonly workerUrl?: string | undefined;
  readonly onOutcome: (
    outcome: SandboxRenderOutcome,
    cancelled: boolean,
  ) => void;
}): void {
  const { playback, isVisible, slotId, workerUrl, onOutcome } = options;
  useEffect(() => {
    if (!isVisible || !playback.active) return;
    let cancelled = false;
    let rafId = 0;
    let lastTs = performance.now();
    let inFlight = false;
    const minIntervalMs = 1000 / Math.max(4, Math.min(24, playback.fps));

    const runTick = async (dtSeconds: number) => {
      const outcome = await getSandboxHost(workerUrl).tick(slotId, dtSeconds);
      inFlight = false;
      onOutcome(outcome, cancelled);
    };

    const loop = (now: number) => {
      if (cancelled) return;
      rafId = requestAnimationFrame(loop);
      if (inFlight || document.hidden) return;
      const elapsed = now - lastTs;
      if (elapsed < minIntervalMs) return;
      lastTs = now;
      inFlight = true;
      void runTick(elapsed / 1000);
    };

    rafId = requestAnimationFrame(loop);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [playback.active, playback.fps, isVisible, slotId, workerUrl, onOutcome]);
}

export function IrisUiHost({
  part,
  instanceId,
  onHostAction,
  onOpenWorkbench,
  workerUrl,
}: {
  readonly part: UiWidgetPart;
  readonly instanceId?: string;
  readonly onHostAction: (widgetId: string, action: UiHostAction) => void;
  readonly onOpenWorkbench?: (() => void) | undefined;
  readonly workerUrl?: string;
}) {
  const reactScopeId = useId().replaceAll(/[^\w-]/gu, "");
  const slotId = instanceId ?? `${part.widgetId}-${reactScopeId}`;
  const shellRef = useRef<HTMLDivElement>(null);
  const isVisible = useElementVisible(shellRef);

  const [tree, setTree] = useState<UiNode | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [playback, setPlayback] = useState<SandboxPlaybackStatus>({
    active: false,
    fps: 20,
  });
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const applyOutcome = useCallback(
    (outcome: SandboxRenderOutcome, cancelled: boolean) => {
      if (cancelled) return;
      if (outcome.ok) {
        setTree(outcome.tree);
        setPlayback(outcome.playback);
        setRuntimeError(null);
        for (const action of outcome.actions) {
          onHostAction(part.widgetId, action);
        }
      } else {
        setPlayback({ active: false, fps: 20 });
        setRuntimeError(outcome.error);
      }
    },
    [onHostAction, part.widgetId],
  );

  useEffect(() => {
    const code = part.compiledCode;
    if (code === undefined) return;
    let cancelled = false;
    const run = async () => {
      const outcome = await getSandboxHost(workerUrl).loadProgram(
        slotId,
        code,
        readDocumentEnvironment(),
      );
      applyOutcome(outcome, cancelled);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [slotId, part.compiledCode, part.revision, workerUrl, applyOutcome]);

  useEffect(
    () => () => {
      getSandboxHost(workerUrl).disposeWidget(slotId);
    },
    [slotId, workerUrl],
  );

  useSandboxPlaybackLoop({
    playback,
    isVisible,
    slotId,
    workerUrl,
    onOutcome: applyOutcome,
  });

  const dispatchEvent = useCallback(
    (nodeId: string, eventName: string, args: readonly unknown[]) => {
      const run = async () => {
        const outcome = await getSandboxHost(workerUrl).invokeEvent(
          slotId,
          `${nodeId}:${eventName}`,
          args,
        );
        applyOutcome(outcome, false);
      };
      void run();
    },
    [slotId, workerUrl, applyOutcome],
  );

  const handleReset = useCallback(() => {
    const run = async () => {
      const outcome = await getSandboxHost(workerUrl).resetWidget(slotId);
      applyOutcome(outcome, false);
    };
    void run();
  }, [slotId, workerUrl, applyOutcome]);

  const effectiveError = part.errorMessage ?? runtimeError;
  const renderedTree =
    tree === null
      ? null
      : renderUiNodeTree(tree, 0, `iris-${reactScopeId}`, dispatchEvent);

  return (
    <div
      ref={shellRef}
      className="iris-ui-widget-shell"
      data-widget-id={part.widgetId}
      data-streaming={part.status === "streaming" ? "true" : "false"}
    >
      <WidgetToolbar
        streaming={part.status === "streaming"}
        hasTree={tree !== null}
        showSource={showSource}
        onReset={handleReset}
        onExpand={() => {
          setExpanded(true);
        }}
        onOpenWorkbench={onOpenWorkbench}
        onToggleSource={() => {
          setShowSource((prev) => !prev);
        }}
      />

      {renderedTree === null ? (
        effectiveError !== null && part.status !== "streaming" ? (
          <div className="iris-ui-widget-fallback">
            <p className="iris-ui-fallback-note">
              Interactive view unavailable ({effectiveError})
            </p>
            <p>{part.fallbackMarkdown}</p>
          </div>
        ) : (
          <div className="iris-ui-widget-loading">
            Rendering interactive view…
          </div>
        )
      ) : (
        <div className="iris-ui-widget-surface">{renderedTree}</div>
      )}

      {showSource ? (
        <pre className="iris-ui-source-pre">
          <code>{part.sourceCode}</code>
        </pre>
      ) : null}

      {expanded && renderedTree !== null ? (
        <WidgetExpandDialog
          open={expanded}
          onClose={() => {
            setExpanded(false);
          }}
        >
          {renderedTree}
        </WidgetExpandDialog>
      ) : null}
    </div>
  );
}
