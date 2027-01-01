import { renderAnnotatedScreenshot } from "#capture/canvas-renderer.ts";
import { formatIssueMarkdown } from "#domain/markdown.ts";
import type {
  Annotation,
  FeedbackDraft,
  RecentSubmission,
} from "#domain/schemas.ts";
import {
  copyTextToClipboard,
  dataUrlToBlob,
  exportLocalBundle,
} from "#shared/local-export.ts";
import type {
  OverlayOpenPayload,
  SubmitFeedbackRequest,
} from "#shared/messages.ts";
import type { ComposerValues } from "./composer-sections.tsx";

export function resolveDialogTitle(
  submission: RecentSubmission | null,
  hasScreenshot: boolean,
): string {
  if (submission !== null) return "Feedback Submitted";
  return hasScreenshot ? "Annotate & Submit Feedback" : "Leave Feedback";
}

async function renderScreenshotForOutput(
  screenshotDataUrl: string | undefined,
  includeScreenshot: boolean,
  annotations: readonly Annotation[],
): Promise<{ readonly dataUrl: string; readonly blob: Blob } | undefined> {
  if (screenshotDataUrl === undefined || !includeScreenshot) {
    return undefined;
  }
  if (annotations.length === 0) {
    return {
      dataUrl: screenshotDataUrl,
      blob: dataUrlToBlob(screenshotDataUrl),
    };
  }
  return await renderAnnotatedScreenshot(screenshotDataUrl, annotations);
}

function commonCaptureFields(
  payload: OverlayOpenPayload,
  values: ComposerValues,
  annotations: readonly Annotation[],
  hasRenderedScreenshot: boolean,
) {
  return {
    mode: payload.mode,
    comment: values.comment,
    kind: values.kind,
    urgency: values.urgency,
    projectSlug: values.projectSlug,
    includeScreenshot: values.includeScreenshot && hasRenderedScreenshot,
    includeConsole: values.includeConsole,
    includeNetwork: values.includeNetwork,
    includePageContext: values.includePageContext,
    annotations: [...annotations],
    trace: payload.trace,
  };
}

export async function buildSubmitRequest(
  payload: OverlayOpenPayload,
  values: ComposerValues,
  screenshotDataUrl: string | undefined,
  annotations: readonly Annotation[],
): Promise<SubmitFeedbackRequest> {
  const rendered = await renderScreenshotForOutput(
    screenshotDataUrl,
    values.includeScreenshot,
    annotations,
  );
  return {
    type: "bf:submit",
    title: values.title.trim(),
    ...commonCaptureFields(
      payload,
      values,
      annotations,
      rendered !== undefined,
    ),
    ...(screenshotDataUrl === undefined ? {} : { screenshotDataUrl }),
    ...(rendered === undefined
      ? {}
      : { annotatedScreenshotDataUrl: rendered.dataUrl }),
  };
}

export async function buildDraftFromOverlay(
  payload: OverlayOpenPayload,
  values: ComposerValues,
  screenshotDataUrl: string | undefined,
  annotations: readonly Annotation[],
): Promise<FeedbackDraft> {
  const rendered = await renderScreenshotForOutput(
    screenshotDataUrl,
    values.includeScreenshot,
    annotations,
  );
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    title: values.title.trim() || "Untitled feedback draft",
    ...commonCaptureFields(
      payload,
      values,
      annotations,
      rendered !== undefined,
    ),
    ...(rendered === undefined ? {} : { screenshotDataUrl: rendered.dataUrl }),
  };
}

export async function exportOverlayBundle(
  payload: OverlayOpenPayload,
  values: ComposerValues,
  screenshotDataUrl: string | undefined,
  annotations: readonly Annotation[],
): Promise<string> {
  const rendered = await renderScreenshotForOutput(
    screenshotDataUrl,
    values.includeScreenshot,
    annotations,
  );
  const markdown = formatIssueMarkdown({
    comment: values.comment,
    annotations,
    trace: {
      ...payload.trace,
      console: values.includeConsole ? payload.trace.console : [],
      network: values.includeNetwork ? payload.trace.network : [],
    },
    includePageContext: values.includePageContext,
    includeConsole: values.includeConsole,
    includeNetwork: values.includeNetwork,
  });
  exportLocalBundle({
    slug: values.projectSlug ?? "feedback",
    markdown,
    trace: payload.trace,
    ...(rendered === undefined ? {} : { pngBlob: rendered.blob }),
  });
  const copied = await copyTextToClipboard(markdown);
  return copied
    ? "Downloaded local bundle and copied Markdown to clipboard."
    : "Downloaded local PNG, trace.json, and Markdown files.";
}
