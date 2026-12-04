import { useState } from "react";
import { GitFork, X } from "lucide-react";
import type { IssueDetailData } from "#client/data/api.ts";
import { editIssue, loadedIssue } from "#client/data/mutations.ts";
import { applyChange } from "#client/controls/issue-actions.ts";
import { IssueSearchCombobox } from "#client/controls/issue-search.tsx";
import {
  Button,
  Dialog,
  IconButton,
  isComposing,
} from "@shepherdjerred/console-ui";
import {
  cannotParent,
  parentRequest,
  removeParent,
} from "./hierarchy-actions.ts";

/** The Parent property: the parent as a link, changed through issue search. */
export function ParentField({
  issue,
  disabled,
}: {
  issue: IssueDetailData;
  disabled: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const { parent } = issue;
  const finish = () => {
    setEditing(false);
    setText("");
  };
  return (
    <>
      {editing ? (
        <div
          className="parent-search"
          onKeyDown={(event) => {
            // Escape during an IME conversion cancels the conversion only.
            if (event.key === "Escape" && !isComposing(event.nativeEvent)) {
              event.stopPropagation();
              finish();
            }
          }}
        >
          <IssueSearchCombobox
            id="property-parent-search"
            label={`Parent of ${issue.identifier}`}
            placeholder="Search for a parent…"
            value={text}
            onValueChange={setText}
            exclude={[
              issue.identifier,
              ...issue.children.map(({ identifier }) => identifier),
            ]}
            autoFocus
            onPick={(identifier) => {
              finish();
              void editIssue(issue.identifier, {
                kind: "parent",
                parentIdentifier: identifier,
              });
            }}
          />
        </div>
      ) : (
        <div className="property-parent">
          <button
            type="button"
            id="property-parent"
            className="property-value"
            disabled={disabled}
            onClick={() => {
              setEditing(true);
            }}
          >
            <span className="ui-sr-only">Parent: </span>
            <GitFork aria-hidden="true" />
            {parent === null ? (
              <span className="property-text ui-muted">Set parent</span>
            ) : (
              <span className="property-text parent-value" title={parent.title}>
                <span className="identifier">{parent.identifier}</span>{" "}
                {parent.title}
              </span>
            )}
          </button>
          {parent !== null && (
            <IconButton
              icon={X}
              label={`Remove parent ${parent.identifier}`}
              disabled={disabled}
              onClick={() => {
                void editIssue(issue.identifier, {
                  kind: "parent",
                  parentIdentifier: null,
                });
              }}
            />
          )}
        </div>
      )}
    </>
  );
}

/** "Set parent…" from a row, the context menu or a selection. */
export function ParentDialog() {
  const request = parentRequest.use();
  const [text, setText] = useState("");
  const close = () => {
    parentRequest.set(undefined);
    setText("");
  };
  const identifiers = request ?? [];
  const subject =
    identifiers.length === 1
      ? (identifiers[0] ?? "")
      : `${String(identifiers.length)} issues`;
  const parented =
    request !== undefined &&
    identifiers.some((identifier) => loadedIssue(identifier).parent !== null);
  return (
    <Dialog
      title={`Set parent of ${subject}`}
      open={request !== undefined}
      onOpenChange={(next) => {
        if (!next) {
          close();
        }
      }}
      size="lg"
    >
      {request !== undefined && (
        <form
          className="parent-dialog"
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <IssueSearchCombobox
            label={`Parent of ${subject}`}
            placeholder="Search for a parent…"
            value={text}
            onValueChange={setText}
            exclude={cannotParent(identifiers)}
            autoFocus
            onPick={(parentIdentifier) => {
              close();
              applyChange(identifiers, { kind: "parent", parentIdentifier });
            }}
          />
          {parented && (
            <div className="detail-actions">
              <Button
                onClick={() => {
                  close();
                  removeParent(identifiers);
                }}
              >
                Remove parent
              </Button>
            </div>
          )}
        </form>
      )}
    </Dialog>
  );
}
