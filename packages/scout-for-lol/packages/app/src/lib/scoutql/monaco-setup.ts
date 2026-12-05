// Bundle only Monaco's core editor API and standard editor contributions
// (suggest, hover, parameter hints, formatting, code actions, semantic tokens,
// find, folding, …) plus the base editor worker. Built-in language definitions
// and TS/CSS/HTML/JSON language services/workers are omitted because ScoutQL
// is a custom language whose providers run on the main thread.
import * as monaco from "monaco-editor/editor/editor.api.js";
// `internal/common/workers.js` side-effect-imports the standard editor
// contributions and registers their services before the first editor mounts.
import "monaco-editor/internal/common/workers.js";
import { loader } from "@monaco-editor/react";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";

// Bundle Monaco locally. The default @monaco-editor/react loader fetches Monaco
// from a CDN, which the app's CSP (script-src / connect-src 'self') blocks.
globalThis.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco });
