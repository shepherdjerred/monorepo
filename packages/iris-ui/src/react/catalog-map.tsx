import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import { useQuery } from "@tanstack/react-query";
import { LocateFixed, MapPin, Maximize2, X } from "lucide-react";
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  handleDialogBackdropClick,
  LIGHT_DISMISS_ATTRS,
  useDocumentDarkMode,
} from "#src/markdown/dialog-utils.ts";
import {
  DEFAULT_FALLBACK_HEX,
  DEFAULT_SERIES_TOKENS,
} from "#src/react/chart-format.ts";
import {
  fitMapLibreToSpec,
  populateMapLibreOverlays,
  type GlMarkerEntry,
  type MapLibreModule,
} from "#src/react/map-gl-layers.ts";
import { MapSpecSchema, type MapSpec } from "#src/react/map-schema.ts";
import { resolveVizColor } from "#src/react/viz-colors.ts";

type MapCanvasController = {
  readonly fitToSpec: () => void;
  readonly focusMarker: (idx: number) => void;
};

function useMapLibreRuntime() {
  return useQuery({
    queryKey: ["iris-ui", "maplibre-runtime"],
    queryFn: async (): Promise<MapLibreModule> => {
      await import("maplibre-gl/dist/maplibre-gl.css");
      const [{ default: workerUrl }, mod] = await Promise.all([
        import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
        import("maplibre-gl"),
      ]);
      mod.setWorkerUrl(workerUrl);
      return mod;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function stripNativeControlTitles(container: HTMLElement): void {
  for (const el of container.querySelectorAll("[title]")) {
    const label = el.getAttribute("title");
    if (
      label !== null &&
      label !== "" &&
      el.getAttribute("aria-label") === null
    ) {
      el.setAttribute("aria-label", label);
    }
    el.removeAttribute("title");
  }
}

function mountMapLibreInstance(input: {
  readonly container: HTMLDivElement;
  readonly maplibregl: MapLibreModule;
  readonly spec: MapSpec;
  readonly isDark: boolean;
}): {
  readonly controller: MapCanvasController;
  readonly cleanup: () => void;
} {
  const { container, maplibregl, spec, isDark } = input;
  const styleName = isDark ? "dark" : "positron";
  const initialCenter: [number, number] =
    spec.center === undefined
      ? [-122.3321, 47.6062]
      : [spec.center[1], spec.center[0]];

  const map = new maplibregl.Map({
    container,
    style: `/api/map-proxy/styles/${styleName}`,
    center: initialCenter,
    zoom: spec.zoom ?? 11,
    scrollZoom: false,
    attributionControl: { compact: true },
  });
  map.addControl(
    new maplibregl.NavigationControl({ showCompass: false }),
    "top-left",
  );
  stripNativeControlTitles(container);

  let disposed = false;
  let markers: GlMarkerEntry[] = [];
  map.on("load", () => {
    if (disposed) return;
    markers = populateMapLibreOverlays(maplibregl, map, container, spec);
    fitMapLibreToSpec(maplibregl, map, spec);
    stripNativeControlTitles(container);
  });

  const observer =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(() => {
          map.resize();
        });
  observer?.observe(container);

  const controller: MapCanvasController = {
    fitToSpec: () => {
      if (!disposed) {
        fitMapLibreToSpec(maplibregl, map, spec);
      }
    },
    focusMarker: (idx: number) => {
      if (disposed) return;
      const target = markers[idx];
      if (target === undefined) return;
      map.flyTo({
        center: [target.lngLat[0], target.lngLat[1]],
        zoom: Math.max(map.getZoom(), 14),
        duration: 450,
      });
      const popup = target.marker.getPopup();
      if (!popup.isOpen()) {
        target.marker.togglePopup();
      }
    },
  };

  return {
    controller,
    cleanup: () => {
      disposed = true;
      observer?.disconnect();
      for (const entry of markers) entry.marker.remove();
      markers = [];
      map.remove();
    },
  };
}

function MapLibreCanvas({
  spec,
  height,
  isDark,
  onControllerChange,
}: {
  readonly spec: MapSpec;
  readonly height: number;
  readonly isDark: boolean;
  readonly onControllerChange?: (
    controller: MapCanvasController | null,
  ) => void;
}): ReactNode {
  const glQuery = useMapLibreRuntime();
  const maplibregl = glQuery.data;

  const attachCanvas = useCallback(
    (container: HTMLDivElement | null) => {
      if (container === null || maplibregl === undefined) return;
      const { controller, cleanup } = mountMapLibreInstance({
        container,
        maplibregl,
        spec,
        isDark,
      });
      onControllerChange?.(controller);
      return () => {
        onControllerChange?.(null);
        cleanup();
      };
    },
    [maplibregl, spec, isDark, onControllerChange],
  );

  if (glQuery.isError) {
    return (
      <div className="iris-mermaid-error" role="alert">
        Could not load interactive vector map runtime.
      </div>
    );
  }

  return (
    <div
      ref={attachCanvas}
      className="iris-map-canvas"
      data-theme={isDark ? "dark" : "light"}
      style={{ height: `${String(height)}px` }}
      role="region"
      aria-label={spec.title ?? "Interactive map"}
    >
      {maplibregl === undefined ? (
        <div className="iris-mermaid-loading" role="status">
          Loading map…
        </div>
      ) : null}
    </div>
  );
}

function ExpandedMapDialog({
  titleId,
  spec,
  isDark,
  onClose,
}: {
  readonly titleId: string;
  readonly spec: MapSpec;
  readonly isDark: boolean;
  readonly onClose: () => void;
}): ReactNode {
  const attachDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog === null) return;
    if (!dialog.open && typeof dialog.showModal === "function") {
      dialog.showModal();
    }
    return () => {
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    };
  }, []);

  return (
    <dialog
      ref={attachDialog}
      className="iris-diagram-lightbox iris-map-lightbox"
      aria-labelledby={titleId}
      {...LIGHT_DISMISS_ATTRS}
      onClose={onClose}
      onClick={(event) => {
        handleDialogBackdropClick(event, event.currentTarget);
      }}
    >
      <div className="iris-diagram-lightbox-shell">
        <header className="iris-diagram-lightbox-bar">
          <h2 id={titleId} className="iris-diagram-lightbox-title">
            {spec.title ?? "Interactive map"}
          </h2>
          <form method="dialog" className="iris-lightbox-close-form">
            <button
              type="submit"
              className="iris-table-action-btn"
              aria-label="Close expanded map"
            >
              <X size={14} aria-hidden="true" />
              <span>Close</span>
            </button>
          </form>
        </header>
        <div className="iris-map-lightbox-body">
          <MapLibreCanvas spec={spec} height={560} isDark={isDark} />
        </div>
      </div>
    </dialog>
  );
}

export function MapRenderer({
  spec,
  extraAction,
}: {
  readonly spec: MapSpec;
  readonly extraAction?: ReactNode;
}): ReactNode {
  const isDark = useDocumentDarkMode();
  const titleId = useId();
  const controllerRef = useRef<MapCanvasController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [activeMarkerIdx, setActiveMarkerIdx] = useState<number | null>(null);

  const handleControllerChange = useCallback(
    (controller: MapCanvasController | null) => {
      controllerRef.current = controller;
    },
    [],
  );

  const height = Math.min(560, Math.max(200, spec.height ?? 320));
  const markers = spec.markers ?? [];

  return (
    <figure className="iris-map-card">
      <div className="iris-mermaid-header">
        <span className="iris-mermaid-label">
          <MapPin size={13} aria-hidden="true" />
          <span>{spec.title ?? "Map"}</span>
        </span>
        <div className="iris-mermaid-actions">
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label="Reset map view"
            data-iris-tooltip="Fit all markers"
            onClick={() => {
              setActiveMarkerIdx(null);
              controllerRef.current?.fitToSpec();
            }}
          >
            <LocateFixed size={13} aria-hidden="true" />
            <span>Fit</span>
          </button>
          <button
            type="button"
            className="iris-table-action-btn"
            aria-label="Expand map fullscreen"
            data-iris-tooltip="Expand map"
            onClick={() => {
              setExpanded(true);
            }}
          >
            <Maximize2 size={13} aria-hidden="true" />
            <span>Expand</span>
          </button>
          {extraAction}
        </div>
      </div>

      <MapLibreCanvas
        spec={spec}
        height={height}
        isDark={isDark}
        onControllerChange={handleControllerChange}
      />

      {markers.length > 0 ? (
        <div className="iris-map-legend" role="list" aria-label="Map locations">
          {markers.map((marker, idx) => {
            const color =
              resolveVizColor(
                marker.color ??
                  DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length],
              ) ??
              DEFAULT_FALLBACK_HEX[idx % DEFAULT_FALLBACK_HEX.length] ??
              "#a64b2a";
            return (
              <button
                key={`${marker.label}-${String(idx)}`}
                type="button"
                className="iris-map-legend-chip"
                data-active={activeMarkerIdx === idx ? "true" : undefined}
                onClick={() => {
                  setActiveMarkerIdx(idx);
                  controllerRef.current?.focusMarker(idx);
                }}
              >
                <span
                  className="iris-ui-chart-dot"
                  style={{ background: color }}
                  aria-hidden="true"
                />
                {marker.badge === undefined ? null : (
                  <span className="iris-map-legend-badge">{marker.badge}</span>
                )}
                <span>{marker.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      {expanded ? (
        <ExpandedMapDialog
          titleId={titleId}
          spec={spec}
          isDark={isDark}
          onClose={() => {
            setExpanded(false);
          }}
        />
      ) : null}
    </figure>
  );
}

export function MapWidget({ node }: { readonly node: UiNode }): ReactNode {
  const spec = useMemo(() => {
    const parsed = MapSpecSchema.safeParse(node.props);
    return parsed.success ? parsed.data : null;
  }, [node.props]);

  if (spec === null) {
    return (
      <div className="iris-mermaid-error" role="alert">
        Invalid Map component props.
      </div>
    );
  }
  return <MapRenderer spec={spec} />;
}
