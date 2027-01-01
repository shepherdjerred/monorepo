# Interactive Visualizer Skill (Tier 2 Inline HTML)

Use this workflow when a question deserves a **rich, custom interactive visualization or simulation** that goes beyond Tier 1 declarative ` ```iris-ui ` SVG blocks — for example:

- 3D cutaways, geometry, or orbital mechanics (Canvas 2D projection or bundled WebGL)
- Continuous physics, fluid/wave/circuit/signal simulations at 30–60 fps
- Dense multi-panel interactive explorable essays or algorithm sandboxes

For standard diagrams, schematics, charts, calculators, and step-through explainers, prefer **Tier 1 ` ```iris-ui `** because it streams immediately with zero extra tool turns.

## Sandbox Contract

Standalone `.html` files attached with `attach_file` render **live inline in Iris chat** inside an opaque-origin `<iframe sandbox="allow-scripts">` with strict CSP (`connect-src 'none'`, zero external network, zero `localStorage`/cookies).

That means your HTML file MUST:

1. **Be 100% self-contained & offline** — inline all CSS and JS (no `<script src="https://...">`, no remote fonts, no `fetch()`). If you need a small npm library, bundle it inline with `bun build` into the `<script>` tag.
2. **Support Light and Dark color schemes** — use `color-scheme: light dark` and `@media (prefers-color-scheme: dark)` (or `light-dark(...)`) with crisp WCAG contrast (`>= 4.5:1` for text, `>= 3:1` for graphics/controls).
3. **Respect reduced motion** — check `matchMedia('(prefers-reduced-motion: reduce)').matches` and default continuous animations to paused (with a visible Play/Pause button) when reduced motion is enabled.
4. **Report ideal height cleanly** — post `{ type: "iris-preview:resize", height: document.documentElement.scrollHeight }` to `window.parent` on load and resize (the host clamps safely to `260..900px` and also provides an Expand fullscreen modal).

## Engineering Workflow

### 1. Build & Verify a Pure Simulation Model First (`simModel`)

Before drawing pixels, write a small pure TypeScript/JS module (`sim-model.ts`) for the math/physics/state machine and run a quick `bun test` sanity check (conservation laws, monotonic trends, boundary conditions, zero `NaN`s). Accurate physics beats decorative animations.

### 2. Author the Single Self-Contained HTML File

Write `$IRIS_SCRATCH/viz-<slug>.html` with:

- Clear, minimal typography and generous padding (no cramped labels or overlapping text).
- Direct manipulation where helpful (clickable/draggable parts, step pills, sliders, Play/Pause + Reset).
- Live numeric readouts synced directly from `simModel`.
- Clean resize reporter:

```html
<script>
  const notifyHeight = () => {
    const h = Math.ceil(document.documentElement.scrollHeight);
    window.parent.postMessage({ type: "iris-preview:resize", height: h }, "*");
  };
  new ResizeObserver(notifyHeight).observe(document.body);
  window.addEventListener("load", notifyHeight);
</script>
```

### 3. Visual Self-Verification Before Attaching

Never attach an unverified HTML visualization blind. Quickly verify it in `toolkit browser`:

1. Create an ephemeral browser session (`SES=$(toolkit browser session create --agent iris --viewport 1200x760)`).
2. Open `file:///abs/path/to/viz-<slug>.html` (`TAB=$(toolkit browser open ... --session "$SES")`).
3. Check `toolkit browser errors --tab "$TAB"` and `toolkit browser console --tab "$TAB"` — fix any JS/canvas errors until zero.
4. Capture a screenshot in the default state AND after toggling a key control (`toolkit browser snap --tab "$TAB" -i`, `click`, `screenshot -o "$IRIS_SCRATCH/viz-check.png"`).
5. Inspect `$IRIS_SCRATCH/viz-check.png` via `context.json` vision — verify labels don't overlap, canvas isn't blank or clipped, and controls are legible.
6. Revoke the browser session (`toolkit browser session revoke "$SES"`).

### 4. Attach Inline

Call `attach_file` with `path`, a clean `name` (e.g. `mosfet-simulation.html`), and a concise `caption`. Follow up in Markdown with a brief explanation of what Jerred can explore in the interactive view.
