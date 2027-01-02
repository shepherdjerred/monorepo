/**
 * Renders one Mermaid diagram inside the sandboxed content origin. The
 * untrusted `.mmd` source is fetched relative to this page and parsed here,
 * never on the app origin.
 */
import mermaid from "mermaid";
import { fitScale } from "#domain/mermaid-fit.ts";
import {
  editorialMermaidConfig,
  mermaidErrorHint,
} from "#domain/mermaid-theme.ts";

/** The body's padding on each side, kept clear around the diagram. */
const MARGIN = 24;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 12;

type PanZoom = { scale: number; x: number; y: number };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseSafeSvg(svgMarkup: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(svgMarkup, "text/html");
  const svg = parsed.body.querySelector("svg");
  if (svg === null || svg.childElementCount === 0) return null;
  for (const script of svg.querySelectorAll("script")) script.remove();
  for (const el of svg.querySelectorAll("*")) {
    const removable: string[] = [];
    for (const attr of el.attributes) {
      if (attr.name.toLowerCase().startsWith("on")) {
        removable.push(attr.name);
      }
    }
    for (const name of removable) {
      el.removeAttribute(name);
    }
  }
  return svg;
}

/**
 * Mermaid sizes its SVG to `max-width: <natural>px`, which shrinks a diagram to
 * fit a narrow frame but leaves a small one tiny in a wide frame. Fit it to the
 * frame instead, now and whenever the frame is resized, and wire wheel/drag
 * zoom controls for standalone inspection.
 */
function installPanZoom(root: HTMLElement): void {
  const svg = root.querySelector("svg");
  const natural = svg?.viewBox.baseVal;
  if (svg === null || natural === undefined || natural.width <= 0) return;
  svg.removeAttribute("height");
  svg.style.maxWidth = "none";

  const view: PanZoom = { scale: 1, x: 0, y: 0 };
  const initialMode: unknown = Reflect.get(globalThis, "__abMode");
  let locked = typeof initialMode === "string" && initialMode !== "focus";

  const controls = document.querySelector("#zoom-controls");
  const syncControlState = (): void => {
    if (!(controls instanceof HTMLElement)) return;
    for (const btn of controls.querySelectorAll("button")) {
      btn.disabled = locked;
    }
  };

  const applyTransform = (): void => {
    svg.style.transform = `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})`;
    svg.style.transformOrigin = "center center";
    const readout = document.querySelector("#zoom-readout");
    if (readout !== null) {
      readout.textContent = `${String(Math.round(view.scale * 100))}%`;
    }
  };

  const fit = (): void => {
    const scale = fitScale(natural, {
      width: Math.max(1, document.body.clientWidth - 2 * MARGIN),
      height: Math.max(1, globalThis.innerHeight - 2 * MARGIN),
    });
    svg.style.width = `${String(Math.floor(natural.width * scale))}px`;
  };

  const reset = (): void => {
    view.scale = 1;
    view.x = 0;
    view.y = 0;
    applyTransform();
  };

  const zoomAt = (factor: number, clientX: number, clientY: number): void => {
    if (locked) return;
    const rect = root.getBoundingClientRect();
    const originX = rect.left + rect.width / 2;
    const originY = rect.top + rect.height / 2;
    const nextScale = clamp(view.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = nextScale / view.scale;
    view.scale = nextScale;
    view.x = clientX - originX - (clientX - originX - view.x) * ratio;
    view.y = clientY - originY - (clientY - originY - view.y) * ratio;
    applyTransform();
  };

  fit();
  applyTransform();
  syncControlState();

  // Restore and lock canonical coordinates when leaving interactive focus
  // (e.g., entering comment mode, exiting active frame, or probing/revealing
  // comment pins) so pinned comment coordinates always align with the SVG.
  globalThis.addEventListener("ab:mode", (event) => {
    const detail: unknown =
      event instanceof CustomEvent ? event.detail : undefined;
    locked = typeof detail === "string" && detail !== "focus";
    if (locked) reset();
    syncControlState();
  });
  globalThis.addEventListener("ab:reset-view", reset);

  globalThis.addEventListener("resize", () => {
    fit();
    globalThis.dispatchEvent(new Event("ab:redraw"));
  });

  root.addEventListener(
    "wheel",
    (event) => {
      if (locked) return;
      event.preventDefault();
      zoomAt(Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
    },
    { passive: false },
  );

  root.addEventListener("pointermove", (event) => {
    if (locked || event.buttons !== 1) return;
    view.x += event.movementX;
    view.y += event.movementY;
    applyTransform();
  });

  root.addEventListener("dblclick", () => {
    if (!locked) reset();
  });

  if (controls instanceof HTMLElement) {
    controls.hidden = false;
    syncControlState();
    controls.querySelector("#zoom-in")?.addEventListener("click", () => {
      const rect = root.getBoundingClientRect();
      zoomAt(1.3, rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    controls.querySelector("#zoom-out")?.addEventListener("click", () => {
      const rect = root.getBoundingClientRect();
      zoomAt(1 / 1.3, rect.left + rect.width / 2, rect.top + rect.height / 2);
    });
    controls.querySelector("#zoom-fit")?.addEventListener("click", reset);
  }
}

async function main(): Promise<void> {
  const root = document.querySelector("#diagram");
  const source = document.body.dataset["source"];
  if (source === undefined || !(root instanceof HTMLElement)) return;
  let text = "";
  try {
    const response = await fetch(source, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    text = await response.text();
    const dark = globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
    mermaid.initialize(editorialMermaidConfig(dark));
    const { svg } = await mermaid.render("diagram-svg", text);
    const parsed = parseSafeSvg(svg);
    if (parsed === null) {
      throw new Error("Mermaid produced empty SVG output.");
    }
    root.replaceChildren(document.importNode(parsed, true));
    installPanZoom(root);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    const hint = mermaidErrorHint(message, text);
    root.textContent =
      hint === null
        ? `Could not render the diagram: ${message}`
        : `Could not render the diagram: ${message}\n\n${hint}`;
    root.className = "error";
  } finally {
    document.querySelector("#ddiagram-svg")?.remove();
  }
  globalThis.dispatchEvent(new Event("ab:redraw"));
}

void main();
