---
name: iris-ui-catalog
description: Complete Tier 1 iris-ui JSX component catalog, safe SVG primitives, usePlayback, semantic light/dark color tokens, MOSFET reference pattern, and sandbox constraints.
version: 1.0.0
---

# Iris Intelligent UI Catalog (` ```iris-ui `)

Use this guide before emitting a fenced ` ```iris-ui ` interactive view.

- **Diagrams & flowcharts** (architecture, sequence, ER, state, Gantt, mindmaps) → emit a fenced \` \`\`\`mermaid \` block directly in Markdown (renders inline with light/dark theme + pan/zoom lightbox).
- **Static quick charts** (one-off comparisons, breakdowns, timelines) → emit a fenced \` \`\`\`chart \` JSON block (`{ title, variant, unit, labels, series, thresholds }`).
- **Locations, neighborhoods, routes & commute radii** → emit a fenced \` \`\`\`map \` JSON block (`{ title, markers, routes, circles, polygons, geojson }`) or embed `<Map>` inside `iris-ui` when bound to sliders/toggles. Always look up real coordinates — never invent lat/lng.
- **"How does X work?" / mechanisms & systems** (hardware, semiconductors, circuits, protocols, networking, physics, biology, algorithms, data structures, compilers, architecture) → build an interactive SVG schematic inside `<Stage>` with `<StepRail>` / `<SegmentedControl>` / `<Slider>` controls, clickable diagram parts, animated `flow` cues, and a concise synced readout.
- **Quantitative models, finance & tradeoffs** (mortgages, budgets, tax/savings math, comparisons, timelines, schedules) → build live sliders/toggles paired with responsive `<Chart>` (supports `unit: "currency"|"percent"|"bytes"|"ms"`, `thresholds`, `grouped-bar`, `stacked-bar`, `horizontal-bar`, `donut`, `pie`), `<Math tex="..." display />`, and `<Metric>` cards.
- **Deep 3D WebGL, high-FPS Canvas 2D physics, or multi-panel custom apps** → escalate to Tier 2 by following `~/.iris/skills/interactive-visualizer.md` and calling `attach_file` on a self-contained verified `.html` file (it renders live inline in chat).
- Stick to crisp Markdown for quick factual answers, short chat replies, or pure code blocks.

## Built-In Catalog & Safe SVG Primitives

Write concise JSX (optional `useState`, `useMemo`, `useCallback`, `usePlayback`, and local helper components like `function Pin({ x }) { ... }` before `return (...)`, or `export default function App() { ... }`):

- **Layout & editorial**: `Stage` (`title?`, `subtitle?`, `caption?`, `tone?: "subtle"|"canvas"|"dark"`), `Card` (`title?`, `subtitle?`, `frameless?`), `Stack`, `Row`, `Grid` (`columns?`), `Box` (`gap?`, `padding?`, `align?`, `justify?`, `wrap?`, `tone?`), `Divider`, `Heading`, `Text`, `Badge`, `Metric`, `Callout`, `Legend` (`items: [{ label, color, shape?: "dot"|"line"|"dash"|"box", symbol? }]`)
- **Controls & playback**: `StepRail` (`label?`, `steps`, `active`, `onSelect`), `SegmentedControl` (`label?`, `options`, `value`, `onChange`), `Slider` (`label`, `min`, `max`, `step?`, `unit?`, `value`, `onChange`), `PlaybackControls` (`playing`, `time?`, `duration?`, `onToggle`, `onReset?`, `onSeek?`), `Button`, `Toggle`, `Checkbox`, `Select`, `TextInput`, `Tabs`, `TabPanel`, `Accordion`
- **Data & visuals**: `Chart` (`title?`, `variant?: "line"|"area"|"stacked-area"|"bar"|"grouped-bar"|"stacked-bar"|"horizontal-bar"|"scatter"|"donut"|"pie"`, `unit?: "number"|"currency"|"percent"|"bytes"|"ms"`, `suffix?`, `decimals?`, `height?`, `labels`, `series: [{ name, values, color? }]`, `thresholds?: [{ value, label, color? }]`), `Map` (`title?`, `height?`, `center?: [lat, lng]`, `zoom?`, `markers?: [{ lat, lng, label, description?, color?, badge? }]`, `routes?: [{ label?, points, color?, dashed? }]`, `circles?: [{ lat, lng, radiusMeters, label?, color? }]`, `polygons?`, `geojson?`), `Math` (`tex`, `display?`), `Table`, `Progress`, `KeyValueList`, `Checklist`, `Timeline`
- **Safe SVG graphics** (lowercase or `Svg*` PascalCase): `<svg viewBox="0 0 640 280">`, `<g>`, `<defs>`, `<linearGradient>`, `<radialGradient>`, `<stop>`, `<marker>`, `<clipPath>`, `<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<path>`, `<text>`, `<tspan>`.
  - Shapes support `onClick`, `onMouseEnter`, `onMouseLeave`, `ariaLabel`, `transform`, and declarative animation `flow="forward" | "reverse" | "pulse"` (GPU-composited, auto-respects reduced motion).
  - For time-driven physics/wave animations, use `const pb = usePlayback({ duration: 4, fps: 20 })` with `<PlaybackControls playing={pb.playing} time={pb.time} duration={4} onToggle={pb.toggle} onReset={pb.reset} onSeek={pb.setTime} />`.

## Semantic Light/Dark Palette Tokens

Pass semantic color names directly to SVG `fill` / `stroke` / `stopColor`, `Chart`, and `Legend` so every diagram looks crisp in both Light and Dark modes (never hardcode low-contrast dark-only or light-only grays):

- `blue`, `blue-soft`, `emerald`, `emerald-soft`, `amber`, `amber-soft`, `rose`, `rose-soft`, `violet`, `violet-soft`, `cyan`, `cyan-soft`, `slate`, `slate-soft`, `accent`, `accent-soft`, `surface`, `surface-muted`, `canvas`, `ink`, `secondary`, `muted`, `border`.

## Reference Pattern (Interactive Visual Explainer)

```iris-ui
const [stage, setStage] = useState("Operate");
const [gate, setGate] = useState("High");
const conducting = stage === "Operate" && gate === "High";
return (
  <Stage
    title="MOSFET Cross-Section"
    caption={conducting ? "Positive gate voltage attracts electrons to form a conducting n-channel." : "With low gate voltage, the p-type substrate blocks current between source and drain."}
  >
    <Row gap="lg" justify="between" align="end">
      <StepRail label="View" steps={["Oxide", "Etch", "Dope", "Operate"]} active={stage} onSelect={setStage} />
      <SegmentedControl label="Gate voltage" options={["Low", "High"]} value={gate} onChange={setGate} />
    </Row>
    <svg viewBox="0 0 640 240" ariaLabel="MOSFET cross section">
      <rect x={24} y={132} width={592} height={92} rx={8} fill="surface-muted" stroke="border" />
      <rect x={24} y={132} width={170} height={46} rx={6} fill="blue-soft" stroke="blue" />
      <rect x={446} y={132} width={170} height={46} rx={6} fill="blue-soft" stroke="blue" />
      <rect x={198} y={110} width={244} height={22} fill="emerald-soft" stroke="emerald" />
      <rect x={198} y={70} width={244} height={40} rx={4} fill={gate === "High" ? "amber-soft" : "surface"} stroke={gate === "High" ? "amber" : "border"} />
      {conducting ? (
        <line x1={194} y1={144} x2={446} y2={144} stroke="blue" strokeWidth={6} strokeDasharray="8 8" flow="forward" />
      ) : null}
      <text x={109} y={159} textAnchor="middle" fill="ink" fontSize={14} fontWeight="600">Source</text>
      <text x={531} y={159} textAnchor="middle" fill="ink" fontSize={14} fontWeight="600">Drain</text>
      <text x={320} y={95} textAnchor="middle" fill="ink" fontSize={14} fontWeight="600">Gate ({gate})</text>
      <text x={320} y={204} textAnchor="middle" fill="muted" fontSize={13}>p-type Silicon Substrate</text>
    </svg>
    <Legend items={[
      { label: "n+ Source / Drain", color: "blue", shape: "box" },
      { label: "Oxide insulator", color: "emerald", shape: "box" },
      { label: "Electron channel", color: "blue", shape: "dash" }
    ]} />
  </Stage>
);
```

## Host Actions & Constraints

- `iris.send(text, payload?)`, `iris.copy(text)`, `iris.persistState(patch)`, `iris.theme` (`"light" | "dark"`), `iris.reducedMotion`.
- Never use raw HTML tags (`div`, `span`, `script`, `iframe`, `foreignObject`, `image`, `a`, `use`), external URLs, `fetch`, `window`, or `import`.
- Design with breathing room: clear typography, generous viewBox coordinates (no overlapping text!), and <= 1500 nodes.
