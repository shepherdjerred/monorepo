import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  FolderSortModeSchema,
  MAX_CUSTOM_FOLDERS_PER_ACCOUNT,
  type CategoryFolderDto,
  type CategoryRuleDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import { FormFooter } from "@shepherdjerred/orange/client/components/form-footer.tsx";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

type FolderDraft = Omit<CategoryFolderDto, "id" | "slug" | "position">;

const EMPTY_FOLDER: FolderDraft = {
  name: "",
  includeRuleIds: [],
  excludeRuleIds: [],
  sortMode: "TOP",
  pinnedInNav: true,
};

type Membership = "ignore" | "include" | "exclude";

export function describeFolder(
  folder: Pick<CategoryFolderDto, "includeRuleIds" | "excludeRuleIds">,
  rules: readonly CategoryRuleDto[],
): string {
  const names = (ids: readonly string[]) =>
    rules
      .filter((rule) => ids.includes(rule.id))
      .map((rule) => rule.shortLabel)
      .join(", ");
  const included = names(folder.includeRuleIds);
  const excluded = names(folder.excludeRuleIds);
  if (included.length === 0) return "No topics left — edit this folder";
  return excluded.length === 0 ? included : `${included} without ${excluded}`;
}

function membershipOf(draft: FolderDraft, ruleId: string): Membership {
  if (draft.includeRuleIds.includes(ruleId)) return "include";
  return draft.excludeRuleIds.includes(ruleId) ? "exclude" : "ignore";
}

function withMembership(
  draft: FolderDraft,
  ruleId: string,
  membership: string,
): FolderDraft {
  const without = (ids: readonly string[]) => ids.filter((id) => id !== ruleId);
  const includeRuleIds = without(draft.includeRuleIds);
  const excludeRuleIds = without(draft.excludeRuleIds);
  if (membership === "include") includeRuleIds.push(ruleId);
  if (membership === "exclude") excludeRuleIds.push(ruleId);
  return { ...draft, includeRuleIds, excludeRuleIds };
}

function FolderForm(props: {
  readonly initial: FolderDraft;
  readonly rules: readonly CategoryRuleDto[];
  readonly submitLabel: string;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onSubmit: (draft: FolderDraft) => void;
  readonly onCancel?: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(props.initial);
  const [needsTopic, setNeedsTopic] = useState(false);
  const error = needsTopic ? "Include at least one topic." : props.error;
  return (
    <form
      className="hn-form"
      aria-label={props.submitLabel}
      onSubmit={(event) => {
        event.preventDefault();
        const missing = draft.includeRuleIds.length === 0;
        setNeedsTopic(missing);
        if (!missing) props.onSubmit({ ...draft, name: draft.name.trim() });
      }}
    >
      <div className="hn-field">
        <label htmlFor={`${id}-name`}>Folder name</label>
        <input
          id={`${id}-name`}
          name="name"
          type="text"
          required
          maxLength={48}
          placeholder="Deep tech"
          value={draft.name}
          onChange={(event) => {
            setDraft({ ...draft, name: event.target.value });
          }}
        />
      </div>
      <fieldset className="hn-folder-rules">
        <legend>Topics</legend>
        {props.rules.map((rule) => (
          <label key={rule.id}>
            <span>{rule.name}</span>
            <select
              name={rule.slug}
              value={membershipOf(draft, rule.id)}
              onChange={(event) => {
                setDraft(withMembership(draft, rule.id, event.target.value));
                setNeedsTopic(false);
              }}
            >
              <option value="ignore">—</option>
              <option value="include">Include</option>
              <option value="exclude">Exclude</option>
            </select>
          </label>
        ))}
      </fieldset>
      <div className="hn-field">
        <label htmlFor={`${id}-sort`}>Sort by</label>
        <select
          id={`${id}-sort`}
          name="sortMode"
          value={draft.sortMode}
          onChange={(event) => {
            setDraft({
              ...draft,
              sortMode: FolderSortModeSchema.parse(event.target.value),
            });
          }}
        >
          <option value="TOP">Front page rank</option>
          <option value="CHRONO">Newest posted</option>
          <option value="NEW">Newest on the front page</option>
        </select>
      </div>
      <label className="hn-check">
        <input
          type="checkbox"
          name="pinnedInNav"
          checked={draft.pinnedInNav}
          onChange={(event) => {
            setDraft({ ...draft, pinnedInNav: event.target.checked });
          }}
        />
        Show in the top bar
      </label>
      <FormFooter
        submitLabel={props.submitLabel}
        pending={props.pending}
        error={error}
        onCancel={props.onCancel}
      />
    </form>
  );
}

function toDraft(folder: CategoryFolderDto): FolderDraft {
  return {
    name: folder.name,
    includeRuleIds: folder.includeRuleIds,
    excludeRuleIds: folder.excludeRuleIds,
    sortMode: folder.sortMode,
    pinnedInNav: folder.pinnedInNav,
  };
}

export function FoldersSection(props: {
  readonly rules: readonly CategoryRuleDto[];
  readonly folders: readonly CategoryFolderDto[];
  readonly onMessage: (message: string) => void;
}) {
  const { folders, rules } = props;
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [openForm, setOpenForm] = useState<string | null>(null);
  const saved = (created: boolean, pinned: boolean) => {
    trackOrangeEvent("orange:folder_saved", { created, pinned });
    props.onMessage("Folder saved.");
    setOpenForm(null);
    return queryClient.invalidateQueries({
      queryKey: trpc.categories.pathKey(),
    });
  };
  const create = useMutation(
    trpc.categories.createFolder.mutationOptions({
      onSuccess: (_result, input) => saved(true, input.pinnedInNav),
    }),
  );
  const update = useMutation(
    trpc.categories.updateFolder.mutationOptions({
      onSuccess: (_result, input) => saved(false, input.pinnedInNav),
    }),
  );
  const remove = useMutation(
    trpc.categories.deleteFolder.mutationOptions({
      onSuccess: () => {
        trackOrangeEvent("orange:folder_deleted", {});
        props.onMessage("Folder deleted.");
        return queryClient.invalidateQueries({
          queryKey: trpc.categories.pathKey(),
        });
      },
    }),
  );
  const closeForm = () => {
    setOpenForm(null);
  };

  return (
    <section className="hn-section-card">
      <h2>
        Folders ({folders.length} of {MAX_CUSTOM_FOLDERS_PER_ACCOUNT})
      </h2>
      <p className="hn-page-intro">
        A folder is its own page of recent stories on the topics you pick.
      </p>
      {remove.error !== null && (
        <p className="hn-form-error" role="alert">
          {remove.error.message}
        </p>
      )}
      {folders.length > 0 && (
        <ul className="hn-rule-list">
          {folders.map((folder) => (
            <li key={folder.id} className="hn-rule-row">
              <div className="hn-rule-name">
                <Link to="/folder/$slug" params={{ slug: folder.slug }}>
                  <strong>{folder.name}</strong>
                </Link>
                <span>{describeFolder(folder, rules)}</span>
                <span className="hn-form-actions">
                  <button
                    type="button"
                    className="hn-meta-action"
                    aria-label={`Edit ${folder.name}`}
                    onClick={() => {
                      update.reset();
                      setOpenForm(folder.id);
                    }}
                  >
                    edit
                  </button>
                  <button
                    type="button"
                    className="hn-meta-action"
                    aria-label={`Delete ${folder.name}`}
                    disabled={remove.isPending}
                    onClick={() => {
                      remove.mutate({ id: folder.id });
                    }}
                  >
                    delete
                  </button>
                </span>
                {openForm === folder.id && (
                  <FolderForm
                    initial={toDraft(folder)}
                    rules={rules}
                    submitLabel="Save folder"
                    pending={update.isPending}
                    error={update.error?.message ?? null}
                    onCancel={closeForm}
                    onSubmit={(draft) => {
                      update.mutate({ id: folder.id, ...draft });
                    }}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {openForm === "new" && (
        <FolderForm
          initial={EMPTY_FOLDER}
          rules={rules}
          submitLabel="Create folder"
          pending={create.isPending}
          error={create.error?.message ?? null}
          onCancel={closeForm}
          onSubmit={(draft) => {
            create.mutate(draft);
          }}
        />
      )}
      {openForm !== "new" &&
        folders.length < MAX_CUSTOM_FOLDERS_PER_ACCOUNT && (
          <button
            type="button"
            className="hn-btn"
            onClick={() => {
              create.reset();
              setOpenForm("new");
            }}
          >
            New folder
          </button>
        )}
    </section>
  );
}
