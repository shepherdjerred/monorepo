import { compileIrisUi } from "#src/compiler/compile.ts";

export type ExtractedChunk =
  | {
      readonly kind: "text";
      readonly partId: string;
      readonly delta: string;
    }
  | {
      readonly kind: "ui_widget";
      readonly partId: string;
      readonly widgetId: string;
      readonly revision: number;
      readonly status: "streaming" | "ready" | "error";
      readonly sourceCode: string;
      readonly compiledCode?: string;
      readonly fallbackMarkdown: string;
      readonly errorMessage?: string;
    };

const OPEN_FENCE = "```iris-ui";
const CLOSE_FENCE_RE = /(?:^|\n)```(?:\r?\n|$)/u;

/**
 * Incrementally separates normal Markdown text from fenced ```iris-ui blocks
 * while assistant tokens stream in, compiling partial widgets progressively.
 */
export class IrisUiStreamExtractor {
  private buffer = "";
  private inUiBlock = false;
  private textPartIndex = 0;
  private widgetIndex = 0;
  private activeWidgetId = "";
  private activeWidgetPartId = "";
  private activeWidgetSource = "";
  private activeWidgetRevision = 0;
  private charsSinceLastCompile = 0;

  push(delta: string): readonly ExtractedChunk[] {
    const outputs: ExtractedChunk[] = [];
    this.buffer += delta;

    for (let guard = 0; guard < 128; guard += 1) {
      const progressed = this.inUiBlock
        ? this.consumeInsideUi(outputs)
        : this.consumeOutsideUi(outputs);
      if (!progressed) break;
    }

    return outputs;
  }

  flush(): readonly ExtractedChunk[] {
    const outputs: ExtractedChunk[] = [];
    if (this.inUiBlock) {
      this.activeWidgetSource += this.buffer;
      this.buffer = "";
      outputs.push(this.compileActiveWidget(false));
      this.inUiBlock = false;
      return outputs;
    }

    if (this.buffer !== "") {
      outputs.push({
        kind: "text",
        partId: `text-${String(this.textPartIndex)}`,
        delta: this.buffer,
      });
      this.buffer = "";
    }
    return outputs;
  }

  private emitText(outputs: ExtractedChunk[], delta: string): void {
    if (delta === "") return;
    outputs.push({
      kind: "text",
      partId: `text-${String(this.textPartIndex)}`,
      delta,
    });
  }

  private consumeOutsideUi(outputs: ExtractedChunk[]): boolean {
    const fenceIdx = this.buffer.indexOf(OPEN_FENCE);
    if (fenceIdx !== -1) {
      const newlineAfter = this.buffer.indexOf("\n", fenceIdx);
      if (newlineAfter === -1) {
        if (fenceIdx > 0) {
          this.emitText(outputs, this.buffer.slice(0, fenceIdx));
          this.buffer = this.buffer.slice(fenceIdx);
        }
        return false;
      }

      if (fenceIdx > 0) {
        this.emitText(outputs, this.buffer.slice(0, fenceIdx));
      }

      this.buffer = this.buffer.slice(newlineAfter + 1);
      this.inUiBlock = true;
      this.widgetIndex += 1;
      const widgetNum = String(this.widgetIndex);
      this.activeWidgetId = `widget-${widgetNum}`;
      this.activeWidgetPartId = `ui-${widgetNum}`;
      this.activeWidgetSource = "";
      this.activeWidgetRevision = 0;
      this.charsSinceLastCompile = 0;
      return true;
    }

    const safeEmitLength = Math.max(0, this.buffer.length - OPEN_FENCE.length);
    if (safeEmitLength > 0) {
      this.emitText(outputs, this.buffer.slice(0, safeEmitLength));
      this.buffer = this.buffer.slice(safeEmitLength);
    }
    return false;
  }

  private consumeInsideUi(outputs: ExtractedChunk[]): boolean {
    const closeMatch = CLOSE_FENCE_RE.exec(this.buffer);
    if (closeMatch !== null) {
      const closeStart = closeMatch.index;
      const closeEnd = closeStart + closeMatch[0].length;
      this.activeWidgetSource += this.buffer.slice(0, closeStart);
      this.buffer = this.buffer.slice(closeEnd);

      outputs.push(this.compileActiveWidget(false));
      this.inUiBlock = false;
      this.textPartIndex += 1;
      return true;
    }

    const safeChunkLength = Math.max(0, this.buffer.length - 6);
    if (safeChunkLength > 0) {
      const chunk = this.buffer.slice(0, safeChunkLength);
      this.activeWidgetSource += chunk;
      this.charsSinceLastCompile += chunk.length;
      this.buffer = this.buffer.slice(safeChunkLength);

      if (this.charsSinceLastCompile >= 48) {
        this.charsSinceLastCompile = 0;
        const compiled = this.compileActiveWidget(true);
        if (compiled.status === "streaming") {
          outputs.push(compiled);
        }
      }
    }
    return false;
  }

  private compileActiveWidget(
    streaming: boolean,
  ): Extract<ExtractedChunk, { kind: "ui_widget" }> {
    this.activeWidgetRevision += 1;
    const compiled = compileIrisUi(this.activeWidgetSource, { streaming });
    if (compiled.ok) {
      return {
        kind: "ui_widget",
        partId: this.activeWidgetPartId,
        widgetId: this.activeWidgetId,
        revision: this.activeWidgetRevision,
        status: streaming ? "streaming" : "ready",
        sourceCode: this.activeWidgetSource,
        compiledCode: compiled.compiledCode,
        fallbackMarkdown: compiled.fallbackMarkdown,
      };
    }

    return {
      kind: "ui_widget",
      partId: this.activeWidgetPartId,
      widgetId: this.activeWidgetId,
      revision: this.activeWidgetRevision,
      status: streaming ? "streaming" : "error",
      sourceCode: this.activeWidgetSource,
      fallbackMarkdown: compiled.fallbackMarkdown,
      errorMessage: compiled.error,
    };
  }
}
