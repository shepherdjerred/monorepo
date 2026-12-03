/**
 * Renders one Mermaid diagram inside the sandboxed content origin. The
 * untrusted `.mmd` source is fetched relative to this page and parsed here,
 * never on the app origin.
 */
import mermaid from "mermaid";
import { fitScale } from "#domain/mermaid-fit.ts";

/** The body's padding on each side, kept clear around the diagram. */
const MARGIN = 24;

/**
 * Mermaid sizes its SVG to `max-width: <natural>px`, which shrinks a diagram to
 * fit a narrow frame but leaves a small one tiny in a wide frame. Fit it to the
 * frame instead, now and whenever the frame is resized.
 */
function fitToFrame(root: Element): void {
  const svg = root.querySelector("svg");
  const natural = svg?.viewBox.baseVal;
  if (svg === null || natural === undefined || natural.width <= 0) return;
  svg.removeAttribute("height");
  svg.style.maxWidth = "none";
  const fit = (): void => {
    const scale = fitScale(natural, {
      width: Math.max(1, document.body.clientWidth - 2 * MARGIN),
      height: Math.max(1, globalThis.innerHeight - 2 * MARGIN),
    });
    svg.style.width = `${String(Math.floor(natural.width * scale))}px`;
  };
  fit();
  globalThis.addEventListener("resize", () => {
    fit();
    globalThis.dispatchEvent(new Event("ab:redraw"));
  });
}

async function main(): Promise<void> {
  const root = document.querySelector("#diagram");
  const source = document.body.dataset["source"];
  if (root === null || source === undefined) return;
  try {
    const response = await fetch(source);
    if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
    const text = await response.text();
    const dark = globalThis.matchMedia("(prefers-color-scheme: dark)").matches;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: dark ? "dark" : "default",
    });
    const { svg } = await mermaid.render("diagram-svg", text);
    root.innerHTML = svg;
    fitToFrame(root);
  } catch (error) {
    root.textContent = `Could not render the diagram: ${
      error instanceof Error ? error.message : "unknown error"
    }`;
    root.className = "error";
  }
  globalThis.dispatchEvent(new Event("ab:redraw"));
}

void main();
