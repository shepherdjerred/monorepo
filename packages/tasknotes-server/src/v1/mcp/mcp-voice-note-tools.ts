export const VOICE_NOTE_MCP_TOOL_DEFINITIONS = [
  {
    name: "facet_list_voice_notes",
    description:
      "Search and list voice notes by text query, processing status, tag, or archive state.",
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        q: {
          type: "string",
          description:
            "Case-insensitive search across title, summary, transcript, and tags",
        },
        status: {
          type: "string",
          enum: ["Pending", "Processing", "Ready", "Failed"],
        },
        tag: { type: "string" },
        include_archived: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 500 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "facet_get_voice_note",
    description:
      "Fetch a single voice note by ID, including transcript, summary, tags, and suggested tasks.",
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        include_deleted: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "facet_update_voice_note",
    description:
      "Update editable fields (title, summary, transcript, tags, archive state) on a voice note.",
    readOnly: false,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        summary: { type: "string" },
        transcript: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        is_archived: { type: "boolean" },
        is_deleted: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "facet_promote_voice_note_task",
    description:
      "Atomically promote a voice note's suggested task into a real Facet task (idempotent if already promoted).",
    readOnly: false,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["voice_note_id", "suggested_task_id"],
      properties: {
        voice_note_id: { type: "string" },
        suggested_task_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "facet_delete_voice_note",
    description: "Soft-delete a voice note.",
    readOnly: false,
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "facet_reprocess_voice_note",
    description:
      "Re-enqueue a voice note for transcription and AI analysis (useful after failure or edits).",
    readOnly: false,
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  },
];
