import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { voiceNotesProcessedTotal } from "../../metrics.ts";
import {
  type Priority,
  VoiceNoteStatus,
  type VoiceNoteSuggestedTask,
} from "../../protocol/generated.ts";
import type { FacetStore } from "../types.ts";

export type VoiceNoteTranscriptionInput = {
  audioBytes: Uint8Array<ArrayBuffer>;
  audioMimeType: string;
  voiceNoteId: string;
};

export type VoiceNoteTranscriber = {
  readonly transcribe: (
    input: VoiceNoteTranscriptionInput,
  ) => Promise<{ rawTranscript: string }>;
};

export type VoiceNoteAnalysisInput = {
  rawTranscript: string;
  recordedAt: string;
  projectNames: readonly string[];
  voiceNoteId: string;
};

export type VoiceNoteAnalysisSuggestedTask = {
  title: string;
  description: string;
  suggested_project_name?: string | undefined;
  suggested_due_date?: string | undefined;
  suggested_priority?: Priority | undefined;
};

export type VoiceNoteAnalysisResult = {
  title: string;
  summary: string;
  transcript: string;
  tags: string[];
  suggestedTasks: VoiceNoteAnalysisSuggestedTask[];
};

export type VoiceNoteAnalyzer = {
  readonly analyze: (
    input: VoiceNoteAnalysisInput,
  ) => Promise<VoiceNoteAnalysisResult>;
};

export type VoiceNoteProcessorOptions = {
  store: FacetStore;
  transcriber: VoiceNoteTranscriber;
  analyzer: VoiceNoteAnalyzer;
  concurrency?: number | undefined;
};

const DEFAULT_CONCURRENCY = 2;
const MAX_ERROR_MESSAGE_LENGTH = 1000;

function toSuggestedTaskDtos(
  items: readonly VoiceNoteAnalysisSuggestedTask[],
): VoiceNoteSuggestedTask[] {
  return items.map((item) => {
    const dto: VoiceNoteSuggestedTask = {
      id: crypto.randomUUID(),
      title: item.title,
      description: item.description,
      dismissed: false,
    };
    if (
      item.suggested_project_name !== undefined &&
      item.suggested_project_name.trim() !== ""
    ) {
      dto.suggested_project_name = item.suggested_project_name.trim();
    }
    if (
      item.suggested_due_date !== undefined &&
      item.suggested_due_date.trim() !== ""
    ) {
      dto.suggested_due_date = item.suggested_due_date.trim();
    }
    if (item.suggested_priority !== undefined) {
      dto.suggested_priority = item.suggested_priority;
    }
    return dto;
  });
}

function formatErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "Voice note processing failed";
  }
  return trimmed.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

export class VoiceNoteProcessor {
  private readonly store: FacetStore;
  private readonly transcriber: VoiceNoteTranscriber;
  private readonly analyzer: VoiceNoteAnalyzer;
  private readonly concurrency: number;
  private readonly inFlight = new Set<string>();
  private readonly queuedIds = new Set<string>();
  private readonly queue: { id: string; userId: string }[] = [];
  private idleResolvers: (() => void)[] = [];

  constructor(options: VoiceNoteProcessorOptions) {
    this.store = options.store;
    this.transcriber = options.transcriber;
    this.analyzer = options.analyzer;
    this.concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  }

  enqueue(voiceNoteId: string, userId: string): void {
    if (this.inFlight.has(voiceNoteId) || this.queuedIds.has(voiceNoteId)) {
      return;
    }
    this.queuedIds.add(voiceNoteId);
    this.queue.push({ id: voiceNoteId, userId });
    this.pump();
  }

  async recoverPending(): Promise<number> {
    const pending = await this.store.listPendingVoiceNoteIds();
    for (const item of pending) {
      this.enqueue(item.id, item.userId);
    }
    return pending.length;
  }

  async drain(): Promise<void> {
    if (this.inFlight.size === 0 && this.queue.length === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private pump(): void {
    while (this.inFlight.size < this.concurrency && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next === undefined) {
        break;
      }
      this.queuedIds.delete(next.id);
      this.inFlight.add(next.id);
      void this.runQueuedItem(next.id, next.userId);
    }
  }

  private async runQueuedItem(id: string, userId: string): Promise<void> {
    try {
      await this.processOne(id, userId);
    } finally {
      this.inFlight.delete(id);
      this.pump();
      if (this.inFlight.size === 0 && this.queue.length === 0) {
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) {
          resolve();
        }
      }
    }
  }

  private async processOne(id: string, userId: string): Promise<void> {
    try {
      const existing = await this.store.getVoiceNote(id, userId);
      if (existing === null || existing.is_deleted) {
        return;
      }
      const audio = await this.store.getVoiceNoteAudio(id, userId);
      if (audio === null) {
        return;
      }

      if (existing.status === VoiceNoteStatus.Pending) {
        await this.store.updateVoiceNote(id, userId, {
          status: VoiceNoteStatus.Processing,
          errorMessage: null,
        });
      }

      const { rawTranscript } = await this.transcriber.transcribe({
        audioBytes: audio.audioBytes,
        audioMimeType: audio.audioMimeType,
        voiceNoteId: id,
      });

      const projects = await this.store.listProjects({
        userId,
        includeDeleted: false,
      });
      const analysis = await this.analyzer.analyze({
        rawTranscript,
        recordedAt: existing.recorded_at,
        projectNames: projects.map((project) => project.name),
        voiceNoteId: id,
      });

      const latest = await this.store.getVoiceNote(id, userId);
      if (latest === null || latest.is_deleted) {
        return;
      }

      const dedupedTags = [
        ...new Set(
          analysis.tags
            .map((tag) => tag.trim().toLowerCase())
            .filter((tag) => tag !== ""),
        ),
      ];

      const resolvedTitle =
        latest.title !== existing.title && latest.title.trim() !== ""
          ? latest.title
          : analysis.title;

      await this.store.updateVoiceNote(id, userId, {
        title: resolvedTitle,
        summary: analysis.summary,
        transcript: analysis.transcript,
        rawTranscript,
        tags: dedupedTags,
        suggestedTasks: toSuggestedTaskDtos(analysis.suggestedTasks),
        status: VoiceNoteStatus.Ready,
        errorMessage: null,
        processedAt: this.store.getNow(),
      });
      voiceNotesProcessedTotal.inc({ status: "ready" });
    } catch (error: unknown) {
      // Recovery retries every pending note, so one outage fails them all.
      reportRepeatingFailure("voice_note_processing_failed", error, {
        operation: "process-voice-note",
        voiceNoteId: id,
      });
      const errorMessage = formatErrorMessage(error);
      try {
        await this.store.updateVoiceNote(id, userId, {
          status: VoiceNoteStatus.Failed,
          errorMessage,
        });
      } catch (updateError: unknown) {
        reportRepeatingFailure("voice_note_failure_not_recorded", updateError, {
          operation: "record-voice-note-failure",
          voiceNoteId: id,
        });
      }
      voiceNotesProcessedTotal.inc({ status: "failed" });
    }
  }
}
