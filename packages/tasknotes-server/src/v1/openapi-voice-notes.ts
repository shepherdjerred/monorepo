function voiceNotePathParam(name: string, description: string) {
  return {
    name,
    in: "path" as const,
    required: true,
    description,
    schema: { type: "string", minLength: 1 },
  };
}

function voiceNoteJsonRef(schemaName: string) {
  return {
    content: {
      "application/json": {
        schema: { $ref: `#/components/schemas/${schemaName}` },
      },
    },
  };
}

function voiceNoteJsonArrayRef(schemaName: string) {
  return {
    content: {
      "application/json": {
        schema: {
          type: "array",
          items: { $ref: `#/components/schemas/${schemaName}` },
        },
      },
    },
  };
}

function voiceNoteJsonRequestBody(schemaName: string) {
  return { required: true, ...voiceNoteJsonRef(schemaName) };
}

function voiceNoteQueryParam(
  name: string,
  schema: Record<string, unknown>,
  description?: string,
) {
  return {
    name,
    in: "query" as const,
    schema,
    ...(description === undefined ? {} : { description }),
  };
}

export function buildVoiceNoteOpenApiSchemas() {
  return {
    VoiceNoteStatus: {
      type: "string",
      enum: ["Pending", "Processing", "Ready", "Failed"],
    },
    VoiceNoteSuggestedTask: {
      type: "object",
      required: ["id", "title", "description", "dismissed"],
      properties: {
        id: { type: "string", format: "uuid" },
        title: { type: "string" },
        description: { type: "string" },
        suggested_project_name: { type: "string" },
        suggested_due_date: { type: "string", format: "date" },
        suggested_priority: { $ref: "#/components/schemas/Priority" },
        created_task_id: { type: "string", format: "uuid" },
        dismissed: { type: "boolean" },
      },
    },
    VoiceNote: {
      type: "object",
      required: [
        "id",
        "user_id",
        "title",
        "summary",
        "transcript",
        "raw_transcript",
        "status",
        "duration_seconds",
        "audio_mime_type",
        "audio_byte_size",
        "source_device",
        "tags",
        "suggested_tasks",
        "recorded_at",
        "is_archived",
        "is_deleted",
        "created_at",
        "updated_at",
      ],
      properties: {
        id: { type: "string", format: "uuid" },
        user_id: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        transcript: { type: "string" },
        raw_transcript: { type: "string" },
        status: { $ref: "#/components/schemas/VoiceNoteStatus" },
        error_message: { type: "string" },
        duration_seconds: { type: "number" },
        audio_mime_type: { type: "string" },
        audio_byte_size: { type: "integer" },
        source_device: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        suggested_tasks: {
          type: "array",
          items: { $ref: "#/components/schemas/VoiceNoteSuggestedTask" },
        },
        recorded_at: { type: "string", format: "date-time" },
        processed_at: { type: "string", format: "date-time" },
        is_archived: { type: "boolean" },
        is_deleted: { type: "boolean" },
        created_at: { type: "string", format: "date-time" },
        updated_at: { type: "string", format: "date-time" },
      },
    },
  };
}

export function buildVoiceNotePaths() {
  const voiceNoteIdParam = voiceNotePathParam("id", "VoiceNote ID");
  const suggestedIdParam = voiceNotePathParam(
    "suggestedId",
    "Suggested task ID",
  );
  const updateVoiceNoteOp = {
    summary: "Update editable fields on a voice note",
    requestBody: voiceNoteJsonRequestBody("UpdateVoiceNoteRequest"),
    responses: {
      "200": {
        description: "Updated voice note",
        ...voiceNoteJsonRef("VoiceNote"),
      },
    },
  };

  return {
    "/api/v1/voice-notes": {
      get: {
        summary: "List and search voice notes",
        parameters: [
          voiceNoteQueryParam("q", { type: "string" }),
          voiceNoteQueryParam("status", {
            $ref: "#/components/schemas/VoiceNoteStatus",
          }),
          voiceNoteQueryParam("tag", { type: "string" }),
          voiceNoteQueryParam("include_archived", {
            type: "string",
            enum: ["true", "false"],
          }),
          voiceNoteQueryParam("limit", {
            type: "integer",
            minimum: 1,
            maximum: 500,
          }),
          voiceNoteQueryParam("offset", { type: "integer", minimum: 0 }),
        ],
        responses: {
          "200": {
            description: "Matching voice notes",
            ...voiceNoteJsonArrayRef("VoiceNote"),
          },
        },
      },
      post: {
        summary:
          "Upload a voice note audio recording (multipart/form-data) and enqueue AI processing",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["audio"],
                properties: {
                  audio: { type: "string", format: "binary" },
                  id: { type: "string", format: "uuid" },
                  recorded_at: { type: "string", format: "date-time" },
                  duration_seconds: { type: "number" },
                  source_device: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Created voice note",
            ...voiceNoteJsonRef("VoiceNote"),
          },
          "200": {
            description: "Existing voice note (idempotent upload)",
            ...voiceNoteJsonRef("VoiceNote"),
          },
        },
      },
    },
    "/api/v1/voice-notes/{id}": {
      parameters: [voiceNoteIdParam],
      get: {
        summary: "Fetch a voice note by ID",
        parameters: [
          voiceNoteQueryParam("include_deleted", {
            type: "string",
            enum: ["true", "false"],
          }),
        ],
        responses: {
          "200": {
            description: "Voice note",
            ...voiceNoteJsonRef("VoiceNote"),
          },
        },
      },
      patch: updateVoiceNoteOp,
      post: updateVoiceNoteOp,
      put: updateVoiceNoteOp,
      delete: {
        summary: "Soft-delete a voice note",
        responses: { "204": { description: "Deleted" } },
      },
    },
    "/api/v1/voice-notes/{id}/audio": {
      parameters: [voiceNoteIdParam],
      get: {
        summary:
          "Stream voice note audio bytes with HTTP Range (206 Partial Content) support",
        responses: {
          "200": { description: "Full audio stream" },
          "206": { description: "Partial audio stream" },
        },
      },
    },
    "/api/v1/voice-notes/{id}/reprocess": {
      parameters: [voiceNoteIdParam],
      post: {
        summary: "Re-enqueue a voice note for transcription and AI analysis",
        responses: {
          "200": {
            description: "Voice note queued for reprocessing",
            ...voiceNoteJsonRef("VoiceNote"),
          },
        },
      },
    },
    "/api/v1/voice-notes/{id}/suggested-tasks/{suggestedId}/promote": {
      parameters: [voiceNoteIdParam, suggestedIdParam],
      post: {
        summary: "Atomically promote a suggested task into a Facet task",
        responses: {
          "200": {
            description: "Created task and updated voice note",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["task", "voice_note"],
                  properties: {
                    task: { $ref: "#/components/schemas/Task" },
                    voice_note: { $ref: "#/components/schemas/VoiceNote" },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/api/v1/voice-notes/{id}/suggested-tasks/{suggestedId}/dismiss": {
      parameters: [voiceNoteIdParam, suggestedIdParam],
      post: {
        summary: "Dismiss a suggested task on a voice note",
        responses: {
          "200": {
            description: "Updated voice note",
            ...voiceNoteJsonRef("VoiceNote"),
          },
        },
      },
    },
  };
}
