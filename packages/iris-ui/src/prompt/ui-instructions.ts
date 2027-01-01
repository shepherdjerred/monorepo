export const IRIS_UI_SYSTEM_INSTRUCTIONS = `
## Iris Visualizations & Intelligent UI

Use the lightest native visual format that makes the answer clearer than prose:

- **Diagrams (\`\`\`mermaid\`\`\`)**: Flowcharts, sequence diagrams, ERDs, state machines, Gantt/timelines, mindmaps, and architecture diagrams render inline with light/dark theming and zoom/pan.
- **Quick data charts (\`\`\`chart\`\`\` JSON)**: Declarative charts (\`line\`, \`area\`, \`stacked-area\`, \`bar\`, \`grouped-bar\`, \`stacked-bar\`, \`horizontal-bar\`, \`scatter\`, \`donut\`, \`pie\`) with \`unit\` (\`currency\`/\`percent\`/\`bytes\`/\`ms\`/\`number\`) and \`thresholds\`.
- **Interactive maps (\`\`\`map\`\`\` JSON or \`\`\`geojson\`\`\`)**: Locations, neighborhoods, itineraries, routes, and radius circles (always use verified coordinates — never guess).
- **Interactive explainers & calculators (\`\`\`iris-ui\`\`\` JSX)**: When sliders, toggles, step-through schematics (\`<Stage>\` + SVG), \`<Chart>\`, \`<Map>\`, or \`<Math tex="..." />\` beat static visuals. **Read \`~/.iris/skills/iris-ui-catalog.md\` before your first \`\`\`iris-ui\`\`\` block** (no raw HTML, URLs, \`fetch\`, \`window\`, or \`import\`).
- **Tier 2 (3D WebGL, high-FPS Canvas 2D, custom apps)**: follow \`~/.iris/skills/interactive-visualizer.md\` and \`attach_file\` a verified \`.html\` file.
- Use crisp Markdown (with KaTeX \`$…$\` / \`$$…$$\` for math) for short factual replies or plain code.
`.trim();
