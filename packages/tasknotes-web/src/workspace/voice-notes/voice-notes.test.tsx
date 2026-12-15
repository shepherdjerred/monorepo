import {
  Priority,
  VoiceNoteStatus,
  type VoiceNote,
} from "@shepherdjerred/facet-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { SidebarNav } from "#ui/sidebar.tsx";
import { task, voiceNote, workspace } from "#workspace/fixtures.ts";
import {
  formatVoiceNoteDuration,
  hasInFlightVoiceNotes,
  visibleVoiceNotes,
  voiceNoteDisplayTitle,
  voiceNotesBadgeCount,
} from "./voice-notes-model.ts";
import { VoiceNotesView } from "./voice-notes.tsx";

function ignore(): void {
  return;
}

function noopPromise(): Promise<void> {
  return Promise.resolve();
}

function renderVoiceNotes(options: {
  notes: VoiceNote[];
  selectedNoteId?: string | null;
  isConnected?: boolean;
  canWrite?: boolean;
}): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const data = workspace({
    tasks: [task({ id: "task-created", title: "Buy coffee beans" })],
    voiceNotes: options.notes,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VoiceNotesView
        data={data}
        profileKey="test-profile"
        isConnected={options.isConnected ?? true}
        canWrite={options.canWrite ?? true}
        selectedNoteId={options.selectedNoteId ?? null}
        noteHref={(id) => `/voice-notes?note=${id}`}
        taskHrefById={(id) => `/inbox?task=${id}`}
        onSelectNote={ignore}
        onOpenTaskById={ignore}
        onLoadAudio={() => Promise.resolve(new Blob())}
        onPromoteSuggestedTask={() =>
          Promise.reject(new Error("not called in static render"))
        }
        onDismissSuggestedTask={() =>
          Promise.reject(new Error("not called in static render"))
        }
        onReprocess={() =>
          Promise.reject(new Error("not called in static render"))
        }
        onUpdate={() =>
          Promise.reject(new Error("not called in static render"))
        }
        onDelete={noopPromise}
        onUploadAudio={() =>
          Promise.reject(new Error("not called in static render"))
        }
        onPollSync={noopPromise}
      />
    </QueryClientProvider>,
  );
}

describe("voice notes model", () => {
  test("counts processing notes and unreviewed suggestions for the nav badge", () => {
    const notes = [
      voiceNote({
        id: "vn-processing",
        status: VoiceNoteStatus.Processing,
        title: "",
      }),
      voiceNote({
        id: "vn-ready",
        suggested_tasks: [
          {
            id: "s-1",
            title: "Open suggestion",
            description: "",
            dismissed: false,
          },
          {
            id: "s-2",
            title: "Already promoted",
            description: "",
            created_task_id: "task-1",
            dismissed: false,
          },
          {
            id: "s-3",
            title: "Dismissed item",
            description: "",
            dismissed: true,
          },
        ],
      }),
      voiceNote({
        id: "vn-archived",
        is_archived: true,
        suggested_tasks: [
          {
            id: "s-4",
            title: "Archived suggestion",
            description: "",
            dismissed: false,
          },
        ],
      }),
      voiceNote({
        id: "vn-deleted",
        is_deleted: true,
        status: VoiceNoteStatus.Pending,
      }),
    ];

    expect(voiceNotesBadgeCount(notes)).toBe(2);
    expect(hasInFlightVoiceNotes(notes)).toBe(true);
    expect(hasInFlightVoiceNotes([notes[1]!, notes[2]!])).toBe(false);
  });

  test("filters by search across title, summary, transcript, and tags and sorts newest first", () => {
    const older = voiceNote({
      id: "vn-old",
      title: "Architecture review",
      summary: "Cache invalidation notes",
      transcript: "We should simplify the sync pipeline.",
      raw_transcript: "um simplify sync pipeline",
      tags: ["engineering"],
      recorded_at: "2026-11-20T10:00:00.000Z",
    });
    const newer = voiceNote({
      id: "vn-new",
      title: "Weekend errands",
      summary: "Pick up paint and brushes",
      transcript: "Stop by the hardware store before noon.",
      raw_transcript: "uh stop by hardware store",
      tags: ["home", "errands"],
      recorded_at: "2026-11-25T10:00:00.000Z",
    });
    const archived = voiceNote({
      id: "vn-arch",
      title: "Archived errand",
      is_archived: true,
      recorded_at: "2026-11-26T10:00:00.000Z",
    });
    const all = [older, newer, archived];

    expect(
      visibleVoiceNotes(all, { query: "", includeArchived: false }).map(
        (item) => item.id,
      ),
    ).toEqual(["vn-new", "vn-old"]);
    expect(
      visibleVoiceNotes(all, { query: "", includeArchived: true }).map(
        (item) => item.id,
      ),
    ).toEqual(["vn-arch", "vn-new", "vn-old"]);
    expect(
      visibleVoiceNotes(all, { query: "hardware", includeArchived: false }).map(
        (item) => item.id,
      ),
    ).toEqual(["vn-new"]);
    expect(
      visibleVoiceNotes(all, {
        query: "engineering",
        includeArchived: false,
      }).map((item) => item.id),
    ).toEqual(["vn-old"]);
  });

  test("formats durations and fallback titles", () => {
    expect(formatVoiceNoteDuration(0)).toBe("0:00");
    expect(formatVoiceNoteDuration(65)).toBe("1:05");
    expect(formatVoiceNoteDuration(3661)).toBe("1:01:01");
    expect(
      voiceNoteDisplayTitle(
        voiceNote({ id: "p", title: "", status: VoiceNoteStatus.Processing }),
      ),
    ).toBe("Transcribing…");
    expect(
      voiceNoteDisplayTitle(
        voiceNote({ id: "f", title: "", status: VoiceNoteStatus.Failed }),
      ),
    ).toBe("Failed voice note");
  });
});

describe("VoiceNotesView", () => {
  test("renders list, detail, suggested tasks, transcript controls, and failed retry action", () => {
    const readyNote = voiceNote({
      id: "vn-ready",
      title: "Coffee & roadmap",
      summary: "Order espresso beans and review Q4 milestones.",
      transcript: "Order espresso beans and review Q4 milestones.",
      raw_transcript: "uh order espresso beans and review q4 milestones",
      tags: ["coffee", "q4"],
      suggested_tasks: [
        {
          id: "st-pending",
          title: "Review Q4 milestones",
          description: "Check blockers with team",
          suggested_project_name: "Roadmap",
          suggested_due_date: "2026-12-01",
          suggested_priority: Priority.P1,
          dismissed: false,
        },
        {
          id: "st-promoted",
          title: "Buy coffee beans",
          description: "",
          created_task_id: "task-created",
          dismissed: false,
        },
        {
          id: "st-dismissed",
          title: "Ignore old idea",
          description: "",
          dismissed: true,
        },
      ],
    });
    const processingNote = voiceNote({
      id: "vn-processing",
      title: "",
      summary: "",
      transcript: "",
      raw_transcript: "",
      status: VoiceNoteStatus.Processing,
      recorded_at: "2026-11-26T09:00:00.000Z",
    });

    const html = renderVoiceNotes({
      notes: [readyNote, processingNote],
      selectedNoteId: readyNote.id,
    });

    expect(html).toContain("Coffee &amp; roadmap");
    expect(html).toContain("Transcribing…");
    expect(html).toContain("Upload audio");
    expect(html).toContain("Add to Facet");
    expect(html).toContain("Dismiss");
    expect(html).toContain("Roadmap");
    expect(html).toContain("Due 2026-12-01");
    expect(html).toContain('href="/inbox?task=task-created"');
    expect(html).toContain("Added");
    expect(html).toContain("Dismissed");
    expect(html).toContain("Cleaned");
    expect(html).toContain("Raw");
    expect(html).toContain("Copy");
    expect(html).toContain("#coffee");
    expect(html).toContain("Archive");
    expect(html).toContain("Delete");

    const failedNote = voiceNote({
      id: "vn-failed",
      title: "Broken recording",
      status: VoiceNoteStatus.Failed,
      error_message: "Transcription provider timed out.",
    });
    const failedHtml = renderVoiceNotes({
      notes: [failedNote],
      selectedNoteId: failedNote.id,
    });
    expect(failedHtml).toContain("Retry");
    expect(failedHtml).toContain("Transcription provider timed out.");
  });

  test("renders Voice Notes navigation item with badge in desktop and mobile Browse nav", () => {
    const desktopHtml = renderToStaticMarkup(
      <SidebarNav
        data={workspace()}
        destination={{ kind: "section", section: "today" }}
        today="2026-04-12"
        inboxCount={0}
        todayCount={0}
        voiceNotesActive
        voiceNotesHref="/voice-notes"
        voiceNotesCount={3}
        onVoiceNotes={ignore}
        onDestination={ignore}
      />,
    );
    expect(desktopHtml).toContain("Voice Notes");
    expect(desktopHtml).toContain('href="/voice-notes"');
    expect(desktopHtml).toContain('class="count">3</span>');

    const mobileBrowseHtml = renderToStaticMarkup(
      <SidebarNav
        data={workspace()}
        destination={{ kind: "section", section: "today" }}
        today="2026-04-12"
        inboxCount={0}
        todayCount={0}
        collectionsOnly
        voiceNotesHref="/voice-notes"
        voiceNotesCount={2}
        onVoiceNotes={ignore}
        onDestination={ignore}
      />,
    );
    expect(mobileBrowseHtml).toContain("Voice Notes");
    expect(mobileBrowseHtml).toContain('class="count">2</span>');
  });
});
