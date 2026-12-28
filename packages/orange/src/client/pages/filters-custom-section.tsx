import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
  MAX_CUSTOM_CATEGORY_PROMPT_CHARS,
  type CategoryRuleDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import { FormFooter } from "@shepherdjerred/orange/client/components/form-footer.tsx";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";
import type { FilterChange } from "@shepherdjerred/orange/client/lib/use-filters.ts";
import { RuleRow } from "./filters-rule-row.tsx";

const SAVED_MESSAGES = {
  started: "Saved. Sorting the last two days of stories now.",
  rate_limited: "Saved. Front page stories will be sorted in a few minutes.",
  paused: "Saved. Sorting is paused, so matches will appear once it resumes.",
} as const;

type CategoryDraft = { readonly name: string; readonly promptText: string };

function CategoryForm(props: {
  readonly initial: CategoryDraft;
  readonly submitLabel: string;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onSubmit: (draft: CategoryDraft) => void;
  readonly onCancel?: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(props.initial.name);
  const [promptText, setPromptText] = useState(props.initial.promptText);
  return (
    <form
      className="hn-form"
      aria-label={props.submitLabel}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit({ name: name.trim(), promptText: promptText.trim() });
      }}
    >
      <div className="hn-field">
        <label htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          name="name"
          type="text"
          required
          maxLength={48}
          placeholder="Retro computing"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="hn-field">
        <label htmlFor={`${id}-prompt`}>Which stories belong in it?</label>
        <textarea
          id={`${id}-prompt`}
          name="promptText"
          rows={3}
          required
          minLength={3}
          maxLength={MAX_CUSTOM_CATEGORY_PROMPT_CHARS}
          aria-describedby={`${id}-count`}
          placeholder="Stories about computers, games, or software from before 2000"
          value={promptText}
          onChange={(event) => {
            setPromptText(event.target.value);
          }}
        />
        <span id={`${id}-count`} className="hn-hint">
          {promptText.length} of {MAX_CUSTOM_CATEGORY_PROMPT_CHARS} characters
        </span>
      </div>
      <FormFooter
        submitLabel={props.submitLabel}
        pending={props.pending}
        error={props.error}
        onCancel={props.onCancel}
      />
    </form>
  );
}

function useCategoryMutations(onMessage: (message: string) => void) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.categories.pathKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.feeds.pathKey() }),
    ]);
  };
  const create = useMutation(
    trpc.categories.createRule.mutationOptions({
      onSuccess: (result) => {
        trackOrangeEvent("orange:custom_category_saved", { created: true });
        onMessage(SAVED_MESSAGES[result.backfill]);
        return refresh();
      },
    }),
  );
  const update = useMutation(
    trpc.categories.updateRule.mutationOptions({
      onSuccess: (result) => {
        trackOrangeEvent("orange:custom_category_saved", { created: false });
        onMessage(SAVED_MESSAGES[result.backfill]);
        return refresh();
      },
    }),
  );
  const remove = useMutation(
    trpc.categories.deleteRule.mutationOptions({
      onSuccess: () => {
        trackOrangeEvent("orange:custom_category_deleted", {});
        onMessage("Category deleted.");
        return refresh();
      },
    }),
  );
  return { create, update, remove };
}

export function CustomCategoriesSection(props: {
  readonly rules: readonly CategoryRuleDto[];
  readonly canEdit: boolean;
  readonly onChange: (change: FilterChange) => void;
  readonly onMessage: (message: string) => void;
}) {
  const { rules, canEdit } = props;
  const { create, update, remove } = useCategoryMutations(props.onMessage);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const full = rules.length >= MAX_CUSTOM_CATEGORIES_PER_ACCOUNT;

  return (
    <section className="hn-block">
      <div className="hn-heading-with-help">
        <h2>
          Your categories ({rules.length} of {MAX_CUSTOM_CATEGORIES_PER_ACCOUNT}
          )
        </h2>
        <details className="hn-help-tip">
          <summary
            aria-label="How custom categories work"
            title="How custom categories work"
          >
            ?
          </summary>
          <p className="hn-help-tip-body">
            Describe any topic in plain English (up to{" "}
            {MAX_CUSTOM_CATEGORIES_PER_ACCOUNT} per account). Orange scores
            incoming Hacker News stories with an LLM and automatically hides,
            dims, or tags matches across every feed based on your chosen
            confidence threshold.
          </p>
        </details>
      </div>
      {remove.error !== null && (
        <p className="hn-form-error" role="alert">
          {remove.error.message}
        </p>
      )}
      {rules.length > 0 && (
        <ul className="hn-plain-list hn-rule-list">
          {rules.map((rule) => (
            <RuleRow key={rule.id} rule={rule} onChange={props.onChange}>
              <span className="hn-rule-prompt">{rule.promptText}</span>
              <span className="hn-form-actions">
                {canEdit && (
                  <button
                    type="button"
                    className="hn-meta-action"
                    aria-label={`Edit ${rule.name}`}
                    onClick={() => {
                      update.reset();
                      setEditingId(rule.id);
                    }}
                  >
                    edit
                  </button>
                )}
                <button
                  type="button"
                  className="hn-meta-action"
                  aria-label={`Delete ${rule.name}`}
                  disabled={remove.isPending}
                  onClick={() => {
                    remove.mutate({ id: rule.id });
                  }}
                >
                  delete
                </button>
              </span>
              {editingId === rule.id && (
                <CategoryForm
                  initial={rule}
                  submitLabel="Save category"
                  pending={update.isPending}
                  error={update.error?.message ?? null}
                  onCancel={() => {
                    setEditingId(null);
                  }}
                  onSubmit={(draft) => {
                    update.mutate(
                      { id: rule.id, ...draft },
                      {
                        onSuccess: () => {
                          setEditingId(null);
                        },
                      },
                    );
                  }}
                />
              )}
            </RuleRow>
          ))}
        </ul>
      )}
      {!canEdit && (
        <p>Adding and editing categories is switched off right now.</p>
      )}
      {canEdit && !full && (
        <CategoryForm
          key={formKey}
          initial={{ name: "", promptText: "" }}
          submitLabel="Add category"
          pending={create.isPending}
          error={create.error?.message ?? null}
          onSubmit={(draft) => {
            create.mutate(draft, {
              onSuccess: () => {
                setFormKey((key) => key + 1);
              },
            });
          }}
        />
      )}
    </section>
  );
}
