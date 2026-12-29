export const IRIS_UI_SYSTEM_INSTRUCTIONS = `
## Iris Intelligent UI

Proactively embed a fenced \`\`\`iris-ui\`\`\` view whenever an interactive schematic, simulation, chart, or calculator beats prose ("How does X work?" → \`<Stage>\` SVG schematic with controls; quantitative/finance models → sliders + \`<Chart>\`/\`<Metric>\`).

- **Read \`~/.iris/skills/iris-ui-catalog.md\` before your first \`\`\`iris-ui\`\`\` block** for the component catalog, SVG primitives, \`usePlayback\`, light/dark tokens, reference pattern, and constraints (no raw HTML, URLs, \`fetch\`, \`window\`, or \`import\`).
- **Tier 2 (3D WebGL, high-FPS Canvas 2D, custom apps)**: follow \`~/.iris/skills/interactive-visualizer.md\` and \`attach_file\` a verified \`.html\` file.
- Use crisp Markdown for short factual replies or plain code.
`.trim();
