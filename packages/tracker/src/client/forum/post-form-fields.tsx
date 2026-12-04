import { X } from "lucide-react";
import {
  Button,
  Chip,
  Field,
  IconButton,
  Textarea,
} from "@shepherdjerred/console-ui";
import { ForumKindSchema, type ForumKind } from "#shared/forum.ts";
import { IssueSearchCombobox } from "#client/controls/issue-search.tsx";
import type { BootstrapData } from "#client/data/api.ts";
import { expiryPresets, presetLocalDateTime } from "./data.ts";

export function NoticeFields({
  baseId,
  actor,
  actors,
  condition,
  setCondition,
  ownerKey,
  setOwnerKey,
  localExpires,
  setLocalExpires,
}: {
  baseId: string;
  actor: { key: string; name: string };
  actors: BootstrapData["actors"];
  condition: string;
  setCondition: (value: string) => void;
  ownerKey: string;
  setOwnerKey: (value: string) => void;
  localExpires: string;
  setLocalExpires: (value: string) => void;
}) {
  const otherActors = actors.filter((candidate) => candidate.key !== actor.key);
  return (
    <>
      <Field label="Exit condition" id={`${baseId}-condition`}>
        {(control) => (
          <Textarea
            {...control}
            required
            value={condition}
            placeholder="What evidence confirms this notice can be resolved?"
            onChange={(event) => {
              setCondition(event.target.value);
            }}
          />
        )}
      </Field>
      <div className="forum-form-row">
        <Field label="Owner" id={`${baseId}-owner`}>
          {(control) => (
            <select
              {...control}
              value={ownerKey}
              onChange={(event) => {
                setOwnerKey(event.target.value);
              }}
            >
              <option value="">Unclaimed</option>
              <option value={actor.key}>
                Me ({actor.name} · {actor.key})
              </option>
              {otherActors.map((candidate) => (
                <option key={candidate.key} value={candidate.key}>
                  {candidate.name} ({candidate.key})
                </option>
              ))}
            </select>
          )}
        </Field>
        <div className="forum-form-stack">
          <Field
            label="Expires at"
            id={`${baseId}-expires`}
            hint="Expiration hides this notice from the active feed; it does not confirm cleanup."
          >
            {(control) => (
              <input
                {...control}
                type="datetime-local"
                value={localExpires}
                onChange={(event) => {
                  setLocalExpires(event.target.value);
                }}
              />
            )}
          </Field>
          <div className="ui-chips" role="group" aria-label="Expire in">
            {expiryPresets.map((preset) => (
              <Button
                key={preset.label}
                onClick={() => {
                  setLocalExpires(presetLocalDateTime(preset.hours));
                }}
              >
                {preset.label}
              </Button>
            ))}
            <Button
              onClick={() => {
                setLocalExpires("");
              }}
            >
              Clear
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

export function LinkedIssuesField({
  baseId,
  linkedIssues,
  setLinkedIssues,
  issueInput,
  setIssueInput,
}: {
  baseId: string;
  linkedIssues: readonly string[];
  setLinkedIssues: (next: string[]) => void;
  issueInput: string;
  setIssueInput: (value: string) => void;
}) {
  function addIdentifier(identifier: string) {
    const normalized = identifier.trim().toUpperCase();
    if (!linkedIssues.includes(normalized)) {
      setLinkedIssues([...linkedIssues, normalized]);
    }
  }
  return (
    <div className="forum-form-stack">
      <Field label="Linked issues" id={`${baseId}-linked-issues`}>
        {(control) => (
          <IssueSearchCombobox
            id={control.id}
            label="Linked issues"
            placeholder="Search or type AI-42…"
            value={issueInput}
            onValueChange={setIssueInput}
            exclude={linkedIssues}
            onPick={(identifier) => {
              addIdentifier(identifier);
              setIssueInput("");
            }}
          />
        )}
      </Field>
      {linkedIssues.length > 0 && (
        <ul className="ui-chips" aria-label="Issues to link">
          {linkedIssues.map((identifier) => (
            <li key={identifier} className="forum-chip-remove">
              <Chip>
                <span className="ui-mono">{identifier}</span>
              </Chip>
              <IconButton
                icon={X}
                label={`Remove ${identifier}`}
                onClick={() => {
                  setLinkedIssues(
                    linkedIssues.filter((item) => item !== identifier),
                  );
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function KindAndProjectSelects({
  baseId,
  isCreate,
  kind,
  setKind,
  projectSlug,
  setProjectSlug,
  projects,
}: {
  baseId: string;
  isCreate: boolean;
  kind: ForumKind;
  setKind: (kind: ForumKind) => void;
  projectSlug: string;
  setProjectSlug: (slug: string) => void;
  projects: BootstrapData["projects"];
}) {
  const activeProjects = projects.filter(
    ({ archivedAt }) => archivedAt === null,
  );
  return (
    <div className="forum-form-row">
      {isCreate && (
        <Field label="Post type" id={`${baseId}-kind`}>
          {(control) => (
            <select
              {...control}
              value={kind}
              onChange={(event) => {
                setKind(ForumKindSchema.parse(event.target.value));
              }}
            >
              <option value="notice">Notice</option>
              <option value="discussion">Discussion</option>
              <option value="question">Question</option>
              <option value="decision">Decision</option>
            </select>
          )}
        </Field>
      )}
      <Field label="Project" id={`${baseId}-project`}>
        {(control) => (
          <select
            {...control}
            value={projectSlug}
            onChange={(event) => {
              setProjectSlug(event.target.value);
            }}
          >
            <option value="">No project</option>
            {activeProjects.map((project) => (
              <option key={project.id} value={project.slug}>
                {project.name}
              </option>
            ))}
          </select>
        )}
      </Field>
    </div>
  );
}
