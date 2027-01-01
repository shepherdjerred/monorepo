import type { Annotation, Rect } from "#domain/schemas.ts";

export type LoadedImage = {
  readonly image: HTMLImageElement;
  readonly width: number;
  readonly height: number;
};

function loadImageFromDataUrl(dataUrl: string): Promise<LoadedImage> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => {
      resolve({
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
      });
    });
    image.addEventListener("error", () => {
      reject(new Error("Failed to decode screenshot image"));
    });
    image.src = dataUrl;
  });
}

/**
 * Crops a full-viewport screenshot using CSS-pixel coordinates scaled by DPR.
 */
export async function cropScreenshotDataUrl(
  fullDataUrl: string,
  cssRect: Rect,
  viewport: { readonly width: number; readonly height: number },
): Promise<string> {
  const { image, width, height } = await loadImageFromDataUrl(fullDataUrl);
  const scaleX = viewport.width > 0 ? width / viewport.width : 1;
  const scaleY = viewport.height > 0 ? height / viewport.height : 1;

  const sx = Math.max(0, Math.min(width - 1, Math.round(cssRect.x * scaleX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(cssRect.y * scaleY)));
  const sw = Math.max(
    1,
    Math.min(width - sx, Math.round(cssRect.width * scaleX)),
  );
  const sh = Math.max(
    1,
    Math.min(height - sy, Math.round(cssRect.height * scaleY)),
  );

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    throw new Error("2D canvas context unavailable");
  }
  ctx.drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL("image/png");
}

function drawPixelatedBlur(ctx: CanvasRenderingContext2D, box: Rect): void {
  const rx = Math.max(0, Math.round(box.x));
  const ry = Math.max(0, Math.round(box.y));
  const rw = Math.max(1, Math.round(box.width));
  const rh = Math.max(1, Math.round(box.height));
  const blockSize = Math.max(10, Math.round(Math.min(rw, rh) / 8));

  const smallW = Math.max(1, Math.ceil(rw / blockSize));
  const smallH = Math.max(1, Math.ceil(rh / blockSize));

  // Destructively downsample then upsample without smoothing so sensitive
  // content cannot be recovered from the exported PNG pixels.
  const scratch = document.createElement("canvas");
  scratch.width = smallW;
  scratch.height = smallH;
  const scratchCtx = scratch.getContext("2d");
  if (scratchCtx === null) return;
  scratchCtx.imageSmoothingEnabled = true;
  scratchCtx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch, 0, 0, smallW, smallH, rx, ry, rw, rh);
  ctx.strokeStyle = "rgba(24, 24, 27, 0.35)";
  ctx.lineWidth = Math.max(1, ctx.canvas.width / 800);
  ctx.strokeRect(rx, ry, rw, rh);
  ctx.restore();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  params: {
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
    readonly color: string;
    readonly lineWidth: number;
  },
): void {
  const { x1, y1, x2, y2, color, lineWidth } = params;
  const headLen = Math.max(14, lineWidth * 4.5);
  const angle = Math.atan2(y2 - y1, x2 - x1);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(
    x2 - headLen * 0.65 * Math.cos(angle),
    y2 - headLen * 0.65 * Math.sin(angle),
  );
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLen * Math.cos(angle - Math.PI / 6),
    y2 - headLen * Math.sin(angle - Math.PI / 6),
  );
  ctx.lineTo(
    x2 - headLen * Math.cos(angle + Math.PI / 6),
    y2 - headLen * Math.sin(angle + Math.PI / 6),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawPin(
  ctx: CanvasRenderingContext2D,
  params: {
    readonly cx: number;
    readonly cy: number;
    readonly number: number;
    readonly color: string;
    readonly scale: number;
  },
): void {
  const { cx, cy, number, color, scale } = params;
  const radius = Math.max(13, Math.round(14 * scale));
  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.35)";
  ctx.shadowBlur = 6 * scale;
  ctx.shadowOffsetY = 2 * scale;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(2, 2.5 * scale);
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  ctx.shadowColor = "transparent";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${String(Math.round(radius * 1.05))}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(number), cx, cy + 0.5 * scale);
  ctx.restore();
}

function drawTextCallout(
  ctx: CanvasRenderingContext2D,
  params: {
    readonly x: number;
    readonly y: number;
    readonly text: string;
    readonly color: string;
    readonly fontSize: number;
    readonly scale: number;
  },
): void {
  const { x, y, text, color, fontSize, scale } = params;
  const trimmed = text.trim();
  if (trimmed.length === 0) return;
  const pxSize = Math.max(14, Math.round(fontSize * scale));
  const padX = Math.round(8 * scale);
  const padY = Math.round(5 * scale);

  ctx.save();
  ctx.font = `600 ${String(pxSize)}px system-ui, -apple-system, sans-serif`;
  const lines = trimmed.split(/\r?\n/u);
  const maxWidth = Math.max(
    ...lines.map((line) => ctx.measureText(line).width),
  );
  const lineHeight = Math.round(pxSize * 1.3);
  const boxW = maxWidth + padX * 2;
  const boxH = lines.length * lineHeight + padY * 2;

  ctx.fillStyle = "rgba(17, 18, 16, 0.88)";
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, 2 * scale);
  ctx.beginPath();
  ctx.roundRect(x, y, boxW, boxH, 6 * scale);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "top";
  for (const [index, line] of lines.entries()) {
    ctx.fillText(line, x + padX, y + padY + index * lineHeight);
  }
  ctx.restore();
}

export function drawAnnotationsOnCanvas(
  ctx: CanvasRenderingContext2D,
  annotations: readonly Annotation[],
): void {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const scale = Math.max(1, Math.min(2.5, width / 1100));

  for (const item of annotations) {
    if (item.type !== "blur") continue;
    drawPixelatedBlur(ctx, {
      x: item.rect.x * width,
      y: item.rect.y * height,
      width: item.rect.width * width,
      height: item.rect.height * height,
    });
  }

  for (const item of annotations) {
    switch (item.type) {
      case "blur": {
        break;
      }
      case "rect": {
        ctx.save();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth * scale;
        ctx.strokeRect(
          item.rect.x * width,
          item.rect.y * height,
          item.rect.width * width,
          item.rect.height * height,
        );
        ctx.restore();
        break;
      }
      case "arrow": {
        drawArrow(ctx, {
          x1: item.start.x * width,
          y1: item.start.y * height,
          x2: item.end.x * width,
          y2: item.end.y * height,
          color: item.color,
          lineWidth: item.strokeWidth * scale,
        });
        break;
      }
      case "freehand": {
        const first = item.points[0];
        if (first === undefined) break;
        ctx.save();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth * scale;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(first.x * width, first.y * height);
        for (const point of item.points.slice(1)) {
          ctx.lineTo(point.x * width, point.y * height);
        }
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "text": {
        drawTextCallout(ctx, {
          x: item.x * width,
          y: item.y * height,
          text: item.text,
          color: item.color,
          fontSize: item.fontSize,
          scale,
        });
        break;
      }
      case "pin": {
        drawPin(ctx, {
          cx: item.x * width,
          cy: item.y * height,
          number: item.number,
          color: item.color,
          scale,
        });
        break;
      }
    }
  }
}

export async function renderAnnotatedScreenshot(
  baseDataUrl: string,
  annotations: readonly Annotation[],
): Promise<{ readonly dataUrl: string; readonly blob: Blob }> {
  const { image, width, height } = await loadImageFromDataUrl(baseDataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) {
    throw new Error("2D canvas context unavailable");
  }
  ctx.drawImage(image, 0, 0);
  drawAnnotationsOnCanvas(ctx, annotations);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((output) => {
      if (output === null) {
        reject(new Error("Canvas failed to encode PNG blob"));
        return;
      }
      resolve(output);
    }, "image/png");
  });

  return {
    dataUrl: canvas.toDataURL("image/png"),
    blob,
  };
}
