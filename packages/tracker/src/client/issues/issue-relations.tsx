import { useId, useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { Trash2 } from "lucide-react";
import { z } from "zod";
import type { IssueDetailData } from "#client/data/api.ts";
import { addRelation, removeRelation } from "#client/data/detail-mutations.ts";
import {
  Button,
  Dialog,
  DialogClose,
  Field,
  IconButton,
  Section,
  Select,
  State,
} from "@shepherdjerred/console-ui";
import { IssueSearchCombobox } from "#client/controls/issue-search.tsx";

const RelationTypeSchema = z.enum([
  "related",
  "blocks",
  "blocked-by",
  "duplicate",
]);

const relationTypes = [
  { value: "related", label: "Related to" },
  { value: "blocks", label: "Blocks" },
  { value: "blocked-by", label: "Blocked by" },
  { value: "duplicate", label: "Duplicate of" },
];

// A relation needs a whole identifier; a search result fills one in.
const identifierPattern = /^[A-Za-z][A-Za-z0-9]*-[1-9]\d*$/u;

/** Find the other issue and say how this one relates to it. */
function AddRelationDialog({
  issue,
  open,
  setOpen,
}: {
  issue: IssueDetailData;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const [target, setTarget] = useState("");
  const [type, setType] =
    useState<z.infer<typeof RelationTypeSchema>>("related");
  const [saving, setSaving] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const formId = useId();
  async function add() {
    // A mistyped identifier is common, so the dialog stays until it is saved.
    setSaving(true);
    const outcome = await addRelation(
      issue.identifier,
      target.trim().toUpperCase(),
      type,
    );
    setSaving(false);
    if (outcome.ok) {
      setOpen(false);
      setTarget("");
    }
  }
  return (
    <Dialog
      title="Add relation"
      open={open}
      onOpenChange={setOpen}
      size="lg"
      actions={
        <>
          <DialogClose render={<Button />}>Cancel</DialogClose>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={saving}
            aria-busy={saving ? true : undefined}
          >
            {saving ? "Adding…" : "Add relation"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="detail-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (identifierPattern.test(target.trim())) {
            void add();
          } else {
            setInvalid(true);
          }
        }}
      >
        <Field label="Relationship">
          {(control) => (
            <Select
              id={control.id}
              fill
              label="Relationship"
              value={type}
              options={relationTypes}
              onValueChange={(value) => {
                setType(RelationTypeSchema.parse(value));
              }}
            />
          )}
        </Field>
        <Field
          label="Issue"
          {...(invalid
            ? { error: "Choose an issue, or type its whole identifier." }
            : {})}
        >
          {(control) => (
            <IssueSearchCombobox
              id={control.id}
              label="Issue"
              value={target}
              onValueChange={(next) => {
                setInvalid(false);
                setTarget(next);
              }}
              exclude={[issue.identifier]}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

/** "blocks", "blocked by", "related" or "duplicate", from this issue's side. */
function relationWord(
  relation: IssueDetailData["relations"][number],
  issueId: string,
) {
  return relation.type === "blocks" && relation.toId === issueId
    ? "blocked by"
    : relation.type;
}

export function IssueRelations({
  issue,
  disabled,
}: {
  issue: IssueDetailData;
  disabled: boolean;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <Section
      title="Relations"
      {...(issue.relations.length === 0
        ? {}
        : { count: issue.relations.length })}
      actions={
        <Button
          disabled={disabled}
          onClick={() => {
            setAdding(true);
          }}
        >
          + Add relation
        </Button>
      }
    >
      {issue.relations.length === 0 ? (
        <State kind="empty">No related issues</State>
      ) : (
        <ul className="detail-rows" aria-label="Relations">
          {issue.relations.map((r) => {
            const other = r.fromId === issue.id ? r.to : r.from;
            return (
              <li className="detail-row" key={r.id}>
                <span className="detail-row-kind">
                  {relationWord(r, issue.id)}
                </span>
                <RouterLink
                  className="detail-row-title"
                  href={`/issues/${other.identifier}`}
                >
                  <span className="identifier">{other.identifier}</span>{" "}
                  {other.title}
                </RouterLink>
                <IconButton
                  icon={Trash2}
                  label={`Remove relation to ${other.identifier}`}
                  disabled={disabled || r.id.startsWith("optimistic-")}
                  onClick={() => {
                    void removeRelation(r);
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}
      <AddRelationDialog issue={issue} open={adding} setOpen={setAdding} />
    </Section>
  );
}
