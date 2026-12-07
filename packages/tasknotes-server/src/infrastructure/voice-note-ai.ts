import {
  createLlmRuntime,
  generateValidatedObject,
  type LlmRuntime,
} from "@shepherdjerred/llm-runtime";
import { z } from "zod";
import { registry } from "../metrics.ts";
import { Priority } from "../protocol/generated.ts";

const OPENAI_TRANSCRIPTIONS_URL =
  "https://api.openai.com/v1/audio/transcriptions";
const DEFAULT_TRANSCRIPTION_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_ANALYSIS_MODEL = "gpt-5.4-mini";

const OpenAiTranscriptionResponseSchema = z.object({
  text: z.string(),
});

const PrioritySchema = z.enum([
  Priority.P1,
  Priority.P2,
  Priority.P3,
  Priority.P4,
]);

const AnalyzedSuggestedTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000),
  suggested_project_name: z.string().trim().min(1).max(120).nullable(),
  suggested_due_date: z.iso.date().nullable(),
  suggested_priority: PrioritySchema.nullable(),
});

const VoiceNoteAnalysisSchema = z.object({
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(2000),
  transcript: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1).max(40)).max(8),
  suggested_tasks: z.array(AnalyzedSuggestedTaskSchema).max(12),
});

const MIME_TO_EXTENSION: Record<string, string> = {
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
};

function filenameForMimeType(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = MIME_TO_EXTENSION[base] ?? "m4a";
  return `voice-note.${ext}`;
}

function readOpenAiApiKey(override?: string): string | undefined {
  const raw = override ?? Bun.env["OPENAI_API_KEY"];
  const trimmed = raw?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

export type OpenAiAudioTranscriberOptions = {
  apiKey?: string | undefined;
  model?: string | undefined;
  endpointUrl?: string | undefined;
  fetchFn?:
    | ((
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => Promise<Response>)
    | undefined;
};

export class OpenAiAudioTranscriber {
  private readonly apiKeyOverride: string | undefined;
  private readonly model: string;
  private readonly endpointUrl: string;
  private readonly fetchFn: (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => Promise<Response>;

  constructor(options?: OpenAiAudioTranscriberOptions) {
    this.apiKeyOverride = options?.apiKey;
    this.model = options?.model ?? DEFAULT_TRANSCRIPTION_MODEL;
    this.endpointUrl = options?.endpointUrl ?? OPENAI_TRANSCRIPTIONS_URL;
    this.fetchFn =
      options?.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  async transcribe(input: {
    audioBytes: Uint8Array<ArrayBuffer>;
    audioMimeType: string;
    voiceNoteId: string;
  }): Promise<{ rawTranscript: string }> {
    const apiKey = readOpenAiApiKey(this.apiKeyOverride);
    if (apiKey === undefined) {
      throw new Error(
        "Voice note transcription failed: OPENAI_API_KEY is not configured",
      );
    }

    const formData = new FormData();
    const file = new File(
      [input.audioBytes],
      filenameForMimeType(input.audioMimeType),
      { type: input.audioMimeType },
    );
    formData.append("file", file);
    formData.append("model", this.model);
    formData.append("response_format", "json");

    const response = await this.fetchFn(this.endpointUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: formData,
    });

    if (!response.ok) {
      const responseText = await response.text();
      const detail = responseText.trim().slice(0, 400);
      throw new Error(
        `OpenAI transcription failed (HTTP ${String(response.status)})${detail === "" ? "" : `: ${detail}`}`,
      );
    }

    const json: unknown = await response.json();
    const parsed = OpenAiTranscriptionResponseSchema.parse(json);
    const rawTranscript = parsed.text.trim();
    if (rawTranscript === "") {
      throw new Error("No speech detected in audio recording");
    }
    return { rawTranscript };
  }
}

export type LlmRuntimeVoiceNoteAnalyzerOptions = {
  apiKey?: string | undefined;
  model?: string | undefined;
  runtime?: LlmRuntime | undefined;
};

const ANALYSIS_SYSTEM_PROMPT = [
  "You analyze spoken voice notes for Facet, a personal task and note system.",
  "Given a raw audio transcript, recording timestamp, and the user's existing project names:",
  "1. Write a concise, descriptive title (3-8 words).",
  "2. Write a clear summary (1-3 sentences).",
  "3. Produce a clean, readable transcript (fix punctuation, capitalization, and obvious speech-to-text glitches while remaining faithful to what was said).",
  "4. Extract up to 8 short lowercase topic tags.",
  "5. Extract concrete actionable tasks explicitly mentioned or implied in the voice note.",
  "   - Match suggested_project_name to one of the user's existing project names when relevant, otherwise null.",
  "   - Set suggested_due_date as YYYY-MM-DD relative to recorded_at only when a due date or timeframe is mentioned, otherwise null.",
  "   - Set suggested_priority to P1 (urgent), P2 (high), P3 (medium), or P4 (normal) when urgency is clear, otherwise null.",
  "   - Do not invent tasks that were not discussed.",
].join("\n");

export class LlmRuntimeVoiceNoteAnalyzer {
  private readonly apiKeyOverride: string | undefined;
  private readonly model: string;
  private cachedRuntime: LlmRuntime | undefined;

  constructor(options?: LlmRuntimeVoiceNoteAnalyzerOptions) {
    this.apiKeyOverride = options?.apiKey;
    this.model = options?.model ?? DEFAULT_ANALYSIS_MODEL;
    this.cachedRuntime = options?.runtime;
  }

  private getRuntime(): LlmRuntime {
    if (this.cachedRuntime !== undefined) {
      return this.cachedRuntime;
    }
    const apiKey = readOpenAiApiKey(this.apiKeyOverride);
    if (apiKey === undefined) {
      throw new Error(
        "Voice note analysis failed: OPENAI_API_KEY is not configured",
      );
    }
    this.cachedRuntime = createLlmRuntime({
      credentials: { openai: { apiKey } },
      service: "tasknotes-server",
      appName: "facet",
      metricsRegister: registry,
    });
    return this.cachedRuntime;
  }

  async analyze(input: {
    rawTranscript: string;
    recordedAt: string;
    projectNames: readonly string[];
    voiceNoteId: string;
  }): Promise<{
    title: string;
    summary: string;
    transcript: string;
    tags: string[];
    suggestedTasks: {
      title: string;
      description: string;
      suggested_project_name?: string | undefined;
      suggested_due_date?: string | undefined;
      suggested_priority?: Priority | undefined;
    }[];
  }> {
    if (input.rawTranscript.trim() === "") {
      throw new Error("No speech detected in audio recording");
    }
    const runtime = this.getRuntime();
    const projectList =
      input.projectNames.length > 0 ? input.projectNames.join(", ") : "Inbox";

    const prompt = [
      `Recorded at: ${input.recordedAt}`,
      `Existing projects: ${projectList}`,
      "",
      "Raw transcript:",
      input.rawTranscript,
    ].join("\n");

    const { object } = await generateValidatedObject(runtime, {
      model: this.model,
      schema: VoiceNoteAnalysisSchema,
      schemaName: "VoiceNoteAnalysis",
      schemaDescription:
        "Structured summary, cleaned transcript, tags, and suggested tasks extracted from a voice note",
      system: ANALYSIS_SYSTEM_PROMPT,
      prompt,
      workload: "voice_note_analysis",
      sessionId: input.voiceNoteId,
    });

    return {
      title: object.title,
      summary: object.summary,
      transcript: object.transcript,
      tags: object.tags,
      suggestedTasks: object.suggested_tasks.map((task) => ({
        title: task.title,
        description: task.description,
        suggested_project_name: task.suggested_project_name ?? undefined,
        suggested_due_date: task.suggested_due_date ?? undefined,
        suggested_priority: task.suggested_priority ?? undefined,
      })),
    };
  }
}
