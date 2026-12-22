import { State } from "@shepherdjerred/console-ui";
import { LogOutIcon, PointerIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  clientToFramePixels,
  docAnchorFromFramePixels,
  frameAnchor,
  framePixelsFromDocAnchor,
  framePixelsToClient,
  contains,
  denormalizeInRect,
  type Point,
} from "#client/lib/geometry.ts";
import { docAnchorFromPoint, type FrameMode } from "./bridge-protocol.ts";
import { useFrameBridge } from "./frame/use-frame-bridge.ts";
import {
  contentFileUrl,
  type AnchorAdapter,
  type PresetId,
  type ViewerProps,
} from "./types.ts";
import { useAdapterRegistration } from "./use-adapter-registration.ts";

export const PRESET_SIZES: Readonly<
  Record<Exclude<PresetId, "responsive">, { width: number; height: number }>
> = {
  mobile: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
};

/** The sandbox every frame carries. `allow-same-origin` is never one of them. */
export const FRAME_SANDBOX = "allow-scripts allow-forms allow-popups";

const PROBE_TIMEOUT_MS = 300;

export function presetSize(
  preset: PresetId,
  published: { width: number; height: number } | null,
  container: { width: number; height: number },
): { width: number; height: number } {
  if (preset === "responsive") {
    return {
      width: Math.max(1, Math.round(container.width)),
      height: Math.max(1, Math.round(container.height)),
    };
  }
  const base = PRESET_SIZES[preset];
  return published?.width === base.width
    ? { width: base.width, height: published.height }
    : base;
}

/** The CSS scale that draws a `size` frame inside `container`. */
export function frameScale(
  size: { width: number; height: number },
  container: { width: number; height: number },
  fit: "width" | "both",
): number {
  if (size.width <= 0 || container.width <= 0) return 1;
  const byWidth = container.width / size.width;
  if (fit === "width") return byWidth;
  const byHeight =
    container.height > 0 ? container.height / size.height : byWidth;
  return Math.min(1, byWidth, byHeight);
}

function frameChrome(
  mode: FrameMode,
  active: boolean,
): { readonly activate: boolean; readonly exit: boolean } {
  return {
    activate: !active && mode !== "node",
    exit: active && mode === "focus",
  };
}

function useContainerSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return;
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, size] as const;
}

export function FrameViewer({
  artifact,
  version,
  mode,
  active,
  onActiveChange,
  review,
  state,
  adapterRef,
  onViewChange,
  onHostInput,
  preset,
}: ViewerProps): React.JSX.Element {
  const [containerRef, container] = useContainerSize();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const probeId = useRef(0);

  const size = presetSize(preset, version.viewport, container);
  const fit = preset === "responsive" || mode === "node" ? "width" : "both";
  const scale = frameScale(size, container, fit);

  const src =
    artifact.kind === "mermaid"
      ? version.contentUrl
      : contentFileUrl(version, version.entryPath);
  const prefixPathname =
    version.contentUrl === null ? "/" : new URL(version.contentUrl).pathname;
  const commenting = review?.commentMode === true;

  const { bridgeRef, doc, docRef, probesRef } = useFrameBridge({
    frameRef,
    artifactTitle: artifact.title,
    versionId: version.id,
    entryPath: version.entryPath,
    prefixPathname,
    mode,
    active,
    scale,
    state,
    onViewChange,
    onHostInput,
  });

  const adapter = useMemo<AnchorAdapter>(() => {
    function measure() {
      const frame = frameRef.current;
      if (frame === null) return null;
      const rect = frame.getBoundingClientRect();
      const width = frame.offsetWidth;
      return {
        rect,
        scale: width > 0 ? rect.width / width : 1,
        viewportWidth: width,
      };
    }
    function localAnchor(point: Point) {
      const measured = measure();
      if (measured === null || !contains(measured.rect, point)) return null;
      const current = docRef.current;
      if (current === null || current.width <= 0)
        return frameAnchor(measured.rect, point);
      const pixels = clientToFramePixels(measured.rect, measured.scale, point);
      return pixels === null
        ? null
        : docAnchorFromFramePixels(pixels, current, measured.viewportWidth);
    }
    return {
      toAnchor: localAnchor,
      toClient(anchor) {
        const measured = measure();
        if (measured === null) return null;
        if (anchor.type === "frame")
          return denormalizeInRect(measured.rect, anchor);
        const current = docRef.current;
        const readable =
          anchor.type === "doc" &&
          current?.width !== undefined &&
          current.width > 0;
        return readable
          ? framePixelsToClient(
              measured.rect,
              measured.scale,
              framePixelsFromDocAnchor(anchor, current, measured.viewportWidth),
            )
          : null;
      },
      probe(point) {
        const measured = measure();
        const host = bridgeRef.current;
        const pixels =
          measured === null
            ? null
            : clientToFramePixels(measured.rect, measured.scale, point);
        if (
          host === null ||
          measured === null ||
          pixels === null ||
          !host.connected()
        )
          return Promise.resolve(localAnchor(point));
        probeId.current += 1;
        const id = probeId.current;
        return new Promise((resolve) => {
          const done = (anchor: ReturnType<typeof localAnchor>): void => {
            clearTimeout(timer);
            probesRef.current.delete(id);
            resolve(anchor);
          };
          const timer = setTimeout(() => {
            done(localAnchor(point));
          }, PROBE_TIMEOUT_MS);
          probesRef.current.set(id, (answer) => {
            done(
              docAnchorFromPoint(
                answer,
                docRef.current ?? { width: 0, path: version.entryPath },
                measured.viewportWidth,
              ),
            );
          });
          host.send({ ab: 1, t: "probe", id, x: pixels.x, y: pixels.y });
        });
      },
      reveal(anchor) {
        if (anchor.type !== "doc") return;
        const current = docRef.current;
        const ratio =
          current !== null && current.width > 0
            ? current.width / anchor.docWidth
            : 1;
        bridgeRef.current?.send({
          ab: 1,
          t: "scrollTo",
          x: 0,
          y: Math.max(0, anchor.y * ratio - 120),
        });
      },
      approximate: (anchor) => anchor.type === "frame",
    };
  }, [bridgeRef, docRef, probesRef, version.entryPath]);

  useAdapterRegistration(adapterRef, adapter, onViewChange);

  useEffect(() => {
    onViewChange();
  }, [scale, size.width, size.height, onViewChange]);

  const activate = useCallback(() => {
    onActiveChange(true);
    requestAnimationFrame(() => frameRef.current?.focus());
  }, [onActiveChange]);

  if (src === null)
    return <State kind="empty">This version’s files were deleted.</State>;

  const connected = doc !== null;
  const chrome = frameChrome(mode, active);
  const wrapperStyle =
    fit === "width"
      ? { width: "100%", height: "100%" }
      : { width: size.width * scale, height: size.height * scale };

  return (
    <div className="ar-frame-viewer" ref={containerRef} data-mode={mode}>
      <div
        className="ar-frame-box"
        style={wrapperStyle}
        data-active={active}
        data-bridge={connected ? "connected" : "none"}
      >
        <iframe
          ref={frameRef}
          className="ar-frame"
          data-testid="artifact-frame"
          title={`${artifact.title}, version ${String(version.number)}`}
          src={src}
          sandbox={FRAME_SANDBOX}
          referrerPolicy="no-referrer"
          allow=""
          loading="eager"
          inert={!active}
          style={{
            width: size.width,
            height: size.height,
            transform: `scale(${String(scale)})`,
          }}
        />
        {commenting ? (
          <div
            className="ar-frame-catcher"
            data-testid="comment-catcher"
            onWheel={(event) => {
              const current = docRef.current;
              if (current === null) return;
              bridgeRef.current?.send({
                ab: 1,
                t: "scrollTo",
                x: Math.max(0, current.scrollX + event.deltaX / scale),
                y: Math.max(0, current.scrollY + event.deltaY / scale),
              });
            }}
          />
        ) : chrome.activate ? (
          <button
            type="button"
            className="ar-frame-activate"
            onClick={activate}
          >
            <PointerIcon aria-hidden="true" />
            <span>Click to interact</span>
          </button>
        ) : null}
      </div>
      {chrome.exit ? (
        <button
          type="button"
          className="ar-exit-chip"
          aria-keyshortcuts="Escape"
          onClick={() => {
            onActiveChange(false);
          }}
        >
          <LogOutIcon aria-hidden="true" />
          Exit <kbd>Esc</kbd>
        </button>
      ) : null}
      {mode === "focus" && !connected ? (
        <span className="ar-badge-approx" role="status">
          Pins are approximate: this page did not report its layout.
        </span>
      ) : null}
    </div>
  );
}
