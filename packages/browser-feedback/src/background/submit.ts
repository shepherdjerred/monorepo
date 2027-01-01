import type { AgentEnvelope } from "@shepherdjerred/agent-identity/schema";
import { formatIssueMarkdown, formatIssueTitle } from "#domain/markdown.ts";
import { redactTraceBundle } from "#domain/redaction.ts";
import type {
  ExtensionSettings,
  FeedbackDraft,
  RecentSubmission,
  TraceBundle,
} from "#domain/schemas.ts";
import { dataUrlToBlob } from "#shared/local-export.ts";
import type { SubmitFeedbackRequest, SubmitResult } from "#shared/messages.ts";
import {
  buildTrackerActor,
  createTrackerIssue,
  normalizeTrackerBaseUrl,
  TrackerApiError,
  uploadTrackerAttachment,
  type CreatedIssue,
} from "#shared/tracker-api.ts";
import {
  deleteDraft,
  loadBootstrapCache,
  loadSettings,
  recordRecentSubmission,
  upsertDraft,
} from "./storage.ts";

type AttachmentRef = { readonly filename: string; readonly url: string };

type UploadedAttachmentsResult = {
  readonly attachmentIds: readonly string[];
  readonly screenshotAttachment?: AttachmentRef;
  readonly traceAttachment?: AttachmentRef;
};

function buildDraftFromRequest(
  request: SubmitFeedbackRequest,
  errorMessage: string,
): FeedbackDraft {
  return {
    id: request.draftId ?? crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    mode: request.mode,
    title: request.title,
    comment: request.comment,
    kind: request.kind,
    urgency: request.urgency,
    projectSlug: request.projectSlug,
    includeScreenshot: request.includeScreenshot,
    includeConsole: request.includeConsole,
    includeNetwork: request.includeNetwork,
    includePageContext: request.includePageContext,
    ...(request.screenshotDataUrl === undefined
      ? {}
      : { screenshotDataUrl: request.screenshotDataUrl }),
    annotations: request.annotations,
    trace: redactTraceBundle(request.trace),
    lastError: errorMessage,
  };
}

async function uploadFeedbackAttachments(options: {
  readonly baseUrl: string;
  readonly actor: AgentEnvelope;
  readonly request: SubmitFeedbackRequest;
  readonly filteredTrace: TraceBundle;
}): Promise<UploadedAttachmentsResult> {
  const { baseUrl, actor, request, filteredTrace } = options;
  const attachmentIds: string[] = [];
  let screenshotAttachment: AttachmentRef | undefined;
  let traceAttachment: AttachmentRef | undefined;

  const uploadScreenshotDataUrl =
    request.annotatedScreenshotDataUrl ?? request.screenshotDataUrl;
  if (uploadScreenshotDataUrl !== undefined && request.includeScreenshot) {
    const uploaded = await uploadTrackerAttachment({
      baseUrl,
      blob: dataUrlToBlob(uploadScreenshotDataUrl),
      filename: "screenshot.png",
      actor,
    });
    attachmentIds.push(uploaded.id);
    screenshotAttachment = { filename: uploaded.filename, url: uploaded.url };
  }

  const hasDiagnostics =
    request.includeConsole ||
    request.includeNetwork ||
    request.includePageContext;
  if (hasDiagnostics) {
    const traceBlob = new Blob([JSON.stringify(filteredTrace, null, 2)], {
      type: "application/json",
    });
    const uploaded = await uploadTrackerAttachment({
      baseUrl,
      blob: traceBlob,
      filename: "trace.json",
      actor,
    });
    attachmentIds.push(uploaded.id);
    traceAttachment = { filename: uploaded.filename, url: uploaded.url };
  }

  return {
    attachmentIds,
    ...(screenshotAttachment === undefined ? {} : { screenshotAttachment }),
    ...(traceAttachment === undefined ? {} : { traceAttachment }),
  };
}

async function resolveDefaultLabels(
  settings: ExtensionSettings,
): Promise<readonly string[]> {
  const labelName = settings.defaultLabel.trim();
  if (labelName.length === 0) return [];
  const bootstrap = await loadBootstrapCache();
  const knownPresent =
    bootstrap === null ||
    bootstrap.labels.some((item) => item.name === labelName);
  return knownPresent ? [labelName] : [];
}

async function createWithLabelFallback(options: {
  readonly baseUrl: string;
  readonly actor: AgentEnvelope;
  readonly settings: ExtensionSettings;
  readonly request: SubmitFeedbackRequest;
  readonly title: string;
  readonly description: string;
  readonly attachmentIds: readonly string[];
}): Promise<{ readonly created: CreatedIssue; readonly warning?: string }> {
  const labels = await resolveDefaultLabels(options.settings);
  const basePayload = {
    baseUrl: options.baseUrl,
    actor: options.actor,
    teamKey: options.settings.teamKey,
    title: options.title,
    description: options.description,
    kind: options.request.kind,
    urgency: options.request.urgency,
    projectSlug: options.request.projectSlug,
    attachmentIds: options.attachmentIds,
  };

  try {
    const created = await createTrackerIssue({ ...basePayload, labels });
    return { created };
  } catch (error: unknown) {
    const isUnknownLabel =
      labels.length > 0 &&
      error instanceof TrackerApiError &&
      error.kind === "http" &&
      error.status === 400 &&
      error.message.includes("Unknown label");
    if (!isUnknownLabel) throw error;
    const created = await createTrackerIssue({ ...basePayload, labels: [] });
    return {
      created,
      warning: `Label "${labels[0] ?? ""}" was missing in Tracker; created without label.`,
    };
  }
}

export async function submitFeedbackToTracker(
  request: SubmitFeedbackRequest,
  extensionVersion: string,
): Promise<SubmitResult> {
  const settings = await loadSettings();
  const baseUrl = normalizeTrackerBaseUrl(settings.trackerUrl);
  const actor = buildTrackerActor(settings, extensionVersion);
  const redactedTrace = redactTraceBundle(request.trace);
  const filteredTrace: TraceBundle = {
    ...redactedTrace,
    console: request.includeConsole ? redactedTrace.console : [],
    network: request.includeNetwork ? redactedTrace.network : [],
  };

  try {
    const uploaded = await uploadFeedbackAttachments({
      baseUrl,
      actor,
      request,
      filteredTrace,
    });

    const title = formatIssueTitle(request.title, redactedTrace.page.url);
    const description = formatIssueMarkdown({
      comment: request.comment,
      annotations: request.annotations,
      trace: filteredTrace,
      includePageContext: request.includePageContext,
      includeConsole: request.includeConsole,
      includeNetwork: request.includeNetwork,
      ...(uploaded.screenshotAttachment === undefined
        ? {}
        : { screenshotAttachment: uploaded.screenshotAttachment }),
      ...(uploaded.traceAttachment === undefined
        ? {}
        : { traceAttachment: uploaded.traceAttachment }),
    });

    const { created, warning } = await createWithLabelFallback({
      baseUrl,
      actor,
      settings,
      request,
      title,
      description,
      attachmentIds: uploaded.attachmentIds,
    });

    const submission: RecentSubmission = {
      identifier: created.identifier,
      title: created.title,
      pageUrl: redactedTrace.page.url,
      issueUrl: `${baseUrl}/issues/${created.identifier}`,
      projectSlug: request.projectSlug,
      createdAt: new Date().toISOString(),
      mode: request.mode,
    };

    await recordRecentSubmission(submission);
    if (request.draftId !== undefined) {
      await deleteDraft(request.draftId);
    }

    return {
      ok: true,
      submission,
      ...(warning === undefined ? {} : { warning }),
    };
  } catch (error: unknown) {
    const offline =
      error instanceof TrackerApiError && error.kind === "unreachable";
    const message =
      error instanceof Error ? error.message : "Failed to submit feedback";
    const draft = buildDraftFromRequest(request, message);
    await upsertDraft(draft);
    return {
      ok: false,
      error: message,
      offline,
      savedDraftId: draft.id,
    };
  }
}
