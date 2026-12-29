# @shepherdjerred/iris-ui

Intelligent UI pipeline and streaming-safe Markdown library for **Iris**:

- **Streaming JSX Compiler (`./compiler`, `./auto-close`, `./stream-extractor`)**: incrementally parses fenced `iris-ui` blocks, auto-closes open JSX tags mid-stream, validates against `ALLOWED_UI_COMPONENTS`, and compiles with `Bun.Transpiler`.
- **Zero-Capability Client Sandbox (`./worker-source`, `./sandbox-host`)**: Web Worker sandbox with stripped globals, 50 ms render watchdog, and state-preserving hooks reconciler.
- **Safe Streaming Markdown (`./markdown`, `./block-scanner`, `./heal-tail`)**: block-memoized `react-markdown` + tail healing + zero-WASM Shiki + image-exfiltration defense.
- **Native React 19 Renderer (`./react`)**: maps `UiNode` trees onto Base UI, `lucide-react`, and `uPlot`.
