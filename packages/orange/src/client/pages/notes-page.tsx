import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import { MuteFiltersSection } from "./notes-filters-section.tsx";
import { AddNoteSection, SavedNotesSection } from "./notes-sections.tsx";

export default function NotesPage(props: {
  readonly viewer: ViewerState | undefined;
  readonly embedded?: boolean | undefined;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const authenticated = props.viewer?.authenticated === true;

  const notesQuery = useQuery(
    trpc.notes.list.queryOptions(undefined, { enabled: authenticated }),
  );
  const filtersQuery = useQuery(
    trpc.library.listMuteFilters.queryOptions(undefined, {
      enabled: authenticated,
    }),
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: trpc.notes.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.items.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.users.pathKey() });
  };

  const upsertNote = useMutation(
    trpc.notes.upsert.mutationOptions({
      onSuccess: () => {
        setStatusMessage("Saved user note.");
        invalidate();
      },
      onError: (err) => {
        setStatusMessage(err.message);
      },
    }),
  );

  const deleteNote = useMutation(
    trpc.notes.delete.mutationOptions({ onSuccess: invalidate }),
  );

  const addFilter = useMutation(
    trpc.library.addMuteFilter.mutationOptions({
      onSuccess: () => {
        setStatusMessage("Added mute filter.");
        invalidate();
      },
      onError: (err) => {
        setStatusMessage(err.message);
      },
    }),
  );

  const removeFilter = useMutation(
    trpc.library.removeMuteFilter.mutationOptions({ onSuccess: invalidate }),
  );

  const importMutation = useMutation(
    trpc.notes.importJson.mutationOptions({
      onSuccess: (res) => {
        setStatusMessage(
          `Imported ${String(res.importedNotes)} notes and ${String(res.importedFilters)} filters.`,
        );
        invalidate();
      },
      onError: (err) => {
        setStatusMessage(err.message);
      },
    }),
  );

  if (props.viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="hn-block">
        {props.embedded !== true && <PageTitle name="Notes and mutes" />}
        {props.embedded === true ? (
          <h2>User Notes &amp; Mute Filters</h2>
        ) : (
          <h1>User Notes &amp; Mute Filters</h1>
        )}
        <p>
          <Link to="/login">Sign in with Hacker News</Link> to sync user notes,
          tags, muted accounts, and keyword/domain filters across all devices.
        </p>
      </div>
    );
  }

  return (
    <div>
      {props.embedded !== true && <PageTitle name="Notes and mutes" />}
      {props.embedded !== true && (
        <h1 className="sr-only">User Notes &amp; Mute Filters</h1>
      )}
      {statusMessage !== null && (
        <div className="hn-banner" role="status">
          <span>{statusMessage}</span>
          <button
            type="button"
            className="hn-btn"
            onClick={() => {
              setStatusMessage(null);
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      <AddNoteSection
        isPending={upsertNote.isPending}
        onSave={(input, onSaved) => {
          upsertNote.mutate(input, { onSuccess: onSaved });
        }}
      />

      <LoadingBlock
        values={{
          notes: Loaded.strict(Loaded.fromQuery(notesQuery)),
          filters: Loaded.strict(Loaded.fromQuery(filtersQuery)),
        }}
      >
        {({ notes, filters }) => (
          <>
            <SavedNotesSection
              notes={notes}
              filters={filters}
              onDeleteNote={(targetUsername) => {
                deleteNote.mutate({ targetUsername });
              }}
              onImport={(payload) => {
                importMutation.mutate(payload);
              }}
              onImportError={(message) => {
                setStatusMessage(message);
              }}
            />

            <MuteFiltersSection
              filters={filters}
              onAddFilter={(input, onAdded) => {
                addFilter.mutate(input, { onSuccess: onAdded });
              }}
              onRemoveFilter={(id) => {
                removeFilter.mutate({ id });
              }}
            />
          </>
        )}
      </LoadingBlock>
    </div>
  );
}
