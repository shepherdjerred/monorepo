import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { useGo } from "#client/routes/navigation.tsx";
import {
  Button,
  Dialog,
  Field,
  FormActions,
  Textarea,
} from "@shepherdjerred/console-ui";
import { IdentifierSchema, TeamKeySchema } from "#shared/schema.ts";
import { IssueSearchCombobox } from "#client/controls/issue-search.tsx";
import { queryClient, useTRPC, type BootstrapData } from "#client/data/api.ts";
import { eventsKey, issueKey, listsKey } from "#client/data/cache.ts";
import { currentActor, useCurrentActor } from "#client/data/identity.ts";
import { priorities } from "#client/data/priority-display.ts";
import { notify } from "#client/ui/toast.ts";
import { ErrorNotice, TeamSelect } from "#client/ui/ui.tsx";
import { useRefreshForum, type PostDetail } from "./data.ts";

/** A forum dialog; the form inside it ends in its own `FormActions`. */
function ForumDialog({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      title={title}
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      size="lg"
    >
      {children}
    </Dialog>
  );
}

export function HandoffNoticeModal({
  open,
  onClose,
  post,
  bootstrap,
}: {
  open: boolean;
  onClose: () => void;
  post: PostDetail;
  bootstrap: BootstrapData;
}) {
  const trpc = useTRPC();
  const me = useCurrentActor();
  const refresh = useRefreshForum();
  const [targetMode, setTargetMode] = useState<string>(post.owner?.key ?? "");
  const [customActorKey, setCustomActorKey] = useState("");
  const [note, setNote] = useState("");

  const knownActors = bootstrap.actors.some((actor) => actor.key === me.key)
    ? bootstrap.actors
    : [me, ...bootstrap.actors];

  const handoff = useMutation(
    trpc.forum.handoff.mutationOptions({
      onSuccess: async (updated) => {
        await refresh();
        notify(
          updated.owner === null
            ? `Cleared owner on ${updated.identifier}`
            : `Handed off ${updated.identifier} to ${updated.owner.name}`,
        );
        setNote("");
        onClose();
      },
    }),
  );

  return (
    <ForumDialog title="Handoff notice" open={open} onClose={onClose}>
      <form
        className="forum-form"
        onSubmit={(event) => {
          event.preventDefault();
          const toActorKey =
            targetMode === "__custom__"
              ? customActorKey.trim() || null
              : targetMode === ""
                ? null
                : targetMode;
          handoff.mutate({
            actor: currentActor(),
            id: post.id,
            toActorKey,
            ...(note.trim() === "" ? {} : { note: note.trim() }),
          });
        }}
      >
        <Field label="Target owner" id="handoff-target-select">
          {(control) => (
            <select
              {...control}
              value={targetMode}
              onChange={(event) => {
                setTargetMode(event.target.value);
              }}
            >
              <option value="">Clear owner (Unclaimed)</option>
              {knownActors.map((actor) => (
                <option key={actor.key} value={actor.key}>
                  {actor.name} ({actor.key})
                </option>
              ))}
              <option value="__custom__">Specific actor key…</option>
            </select>
          )}
        </Field>
        {targetMode === "__custom__" && (
          <Field label="Actor key" id="handoff-custom-actor">
            {(control) => (
              <input
                {...control}
                required
                value={customActorKey}
                placeholder="human:jerred or codex:peer"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => {
                  setCustomActorKey(event.target.value);
                }}
              />
            )}
          </Field>
        )}
        <Field label="Handoff note" id="handoff-note">
          {(control) => (
            <Textarea
              {...control}
              value={note}
              placeholder="Optional context for the next owner…"
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          )}
        </Field>
        {handoff.error !== null && <ErrorNotice error={handoff.error} />}
        <FormActions
          submit="Save handoff"
          pending={handoff.isPending}
          cancel={<Button onClick={onClose}>Cancel</Button>}
        />
      </form>
    </ForumDialog>
  );
}

export function LinkIssueModal({
  open,
  onClose,
  post,
}: {
  open: boolean;
  onClose: () => void;
  post: PostDetail;
}) {
  const trpc = useTRPC();
  const [target, setTarget] = useState("");
  const [tried, setTried] = useState(false);
  const refresh = useRefreshForum();
  const normalized = target.trim().toUpperCase();
  const valid = IdentifierSchema.safeParse(normalized).success;
  const link = useMutation(
    trpc.forum.linkIssue.mutationOptions({
      onSuccess: async () => {
        await Promise.all([
          refresh(),
          queryClient.invalidateQueries({ queryKey: issueKey(normalized) }),
          queryClient.invalidateQueries({ queryKey: eventsKey(normalized) }),
        ]);
        notify(`Linked ${normalized}`);
        setTarget("");
        onClose();
      },
    }),
  );

  return (
    <ForumDialog title="Link issue" open={open} onClose={onClose}>
      <form
        className="forum-form"
        onSubmit={(event) => {
          event.preventDefault();
          setTried(true);
          if (valid) {
            link.mutate({
              actor: currentActor(),
              id: post.id,
              issueIdentifier: normalized,
            });
          }
        }}
      >
        <Field
          label="Issue"
          id="forum-link-issue-input"
          error={
            tried && !valid
              ? "Pick an issue, or type its identifier, such as AI-42."
              : undefined
          }
        >
          {(control) => (
            <IssueSearchCombobox
              id={control.id}
              label="Issue"
              value={target}
              onValueChange={setTarget}
              exclude={post.linkedIssues.map((issue) => issue.identifier)}
              autoFocus
            />
          )}
        </Field>
        {link.error !== null && <ErrorNotice error={link.error} />}
        <FormActions
          submit="Link issue"
          pending={link.isPending}
          pendingLabel="Linking…"
          cancel={<Button onClick={onClose}>Cancel</Button>}
        />
      </form>
    </ForumDialog>
  );
}

export type PromoteTarget = {
  replyId?: string;
  sourceBody: string;
};

function defaultPromoteDescription(
  postIdentifier: string,
  sourceBody: string,
  isReply: boolean,
): string {
  const quoted = sourceBody
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${quoted}\n\n---\nPromoted from ${postIdentifier}${isReply ? " (reply)" : ""}`;
}

export function PromoteToIssueModal({
  open,
  onClose,
  post,
  target,
  bootstrap,
}: {
  open: boolean;
  onClose: () => void;
  post: PostDetail;
  target: PromoteTarget;
  bootstrap: BootstrapData;
}) {
  const trpc = useTRPC();
  const navigate = useGo();
  const refresh = useRefreshForum();
  const isReply = target.replyId !== undefined;
  const defaultTeam =
    bootstrap.teams.find((team) => team.key === "AI")?.key ??
    bootstrap.teams[0]?.key ??
    "AI";
  const [teamKey, setTeamKey] = useState(defaultTeam);
  const [title, setTitle] = useState(
    isReply ? `Follow up from ${post.identifier}: ${post.title}` : post.title,
  );
  const [description, setDescription] = useState(() =>
    defaultPromoteDescription(post.identifier, target.sourceBody, isReply),
  );
  const [priority, setPriority] = useState(0);
  const [projectSlug, setProjectSlug] = useState(post.project?.slug ?? "");

  const promote = useMutation(
    trpc.forum.promoteToIssue.mutationOptions({
      onSuccess: async (result) => {
        await Promise.all([
          refresh(),
          queryClient.invalidateQueries({ queryKey: listsKey }),
          queryClient.invalidateQueries({
            queryKey: issueKey(result.issue.identifier),
          }),
        ]);
        notify(`Created ${result.issue.identifier}`);
        onClose();
        navigate(`/issues/${result.issue.identifier}`);
      },
    }),
  );

  const activeProjects = bootstrap.projects.filter(
    ({ archivedAt }) => archivedAt === null,
  );

  return (
    <ForumDialog title="Promote to issue" open={open} onClose={onClose}>
      <form
        className="forum-form"
        onSubmit={(event) => {
          event.preventDefault();
          promote.mutate({
            actor: currentActor(),
            id: post.id,
            ...(target.replyId === undefined
              ? {}
              : { replyId: target.replyId }),
            teamKey: TeamKeySchema.parse(teamKey),
            title: title.trim(),
            description,
            priority,
            projectSlug: projectSlug === "" ? null : projectSlug,
          });
        }}
      >
        <div className="forum-form-row">
          <Field label="Team" id="promote-team">
            {(control) => (
              <TeamSelect
                id={control.id}
                className={control.className}
                teams={bootstrap.teams}
                value={teamKey}
                onChange={setTeamKey}
              />
            )}
          </Field>
          <Field label="Priority" id="promote-priority">
            {(control) => (
              <select
                {...control}
                value={String(priority)}
                onChange={(event) => {
                  setPriority(Number(event.target.value));
                }}
              >
                {priorities.map((label, index) => (
                  <option key={label} value={String(index)}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Project" id="promote-project">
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
        <Field label="Title" id="promote-title">
          {(control) => (
            <input
              {...control}
              required
              maxLength={500}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="Description" id="promote-description">
          {(control) => (
            <Textarea
              {...control}
              rows={8}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
              }}
            />
          )}
        </Field>
        {promote.error !== null && <ErrorNotice error={promote.error} />}
        <FormActions
          submit="Create issue"
          pending={promote.isPending}
          pendingLabel="Creating…"
          cancel={<Button onClick={onClose}>Cancel</Button>}
        />
      </form>
    </ForumDialog>
  );
}
