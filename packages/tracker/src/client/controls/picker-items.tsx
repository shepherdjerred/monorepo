import type { PickerGroup, PickerOptions } from "@shepherdjerred/console-ui";
import { FolderX, UserRoundX } from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import { currentActor } from "#client/data/identity.ts";
import { Avatar, Swatch } from "#client/ui/ui.tsx";
import { groupActors, matchesQuery } from "./actor-order.ts";

export type SearchPickerKind = "assignee" | "labels" | "project";

/** The value that clears a single-valued property (Unassigned, No project). */
export const noValue = "";

type Context = {
  bootstrap: BootstrapData;
  teamId: string;
  query: string;
  expanded: ReadonlySet<string>;
  /** Unfold a harness's sessions. */
  expand: (group: string) => void;
};

const matches = (text: string, query: string) =>
  text.toLowerCase().includes(query.trim().toLowerCase());

function assigneeOptions({
  bootstrap,
  query,
  expanded,
  expand,
}: Context): PickerOptions {
  const me = currentActor();
  const top = [
    ...(matches("Assign to me", query) || matchesQuery(me, query)
      ? [
          {
            value: me.key,
            label: "Assign to me",
            icon: <Avatar actor={me} decorative />,
            detail: me.name,
          },
        ]
      : []),
    ...(matches("Unassigned", query)
      ? [
          {
            value: noValue,
            label: "Unassigned",
            icon: UserRoundX,
          },
        ]
      : []),
  ];
  const groups: PickerGroup[] = groupActors(
    bootstrap.actors.filter(({ key }) => key !== me.key),
    { query, expanded },
  ).map((group) => ({
    label: group.label,
    options: group.actors.map((actor) => ({
      value: actor.key,
      label: actor.name,
      icon: <Avatar actor={actor} decorative />,
      detail:
        actor.kind === "human"
          ? actor.key
          : actor.key.slice(group.key.length + 1),
    })),
    ...(group.hidden === 0
      ? {}
      : {
          more: {
            label: `${String(group.hidden)} more ${group.label} ${group.hidden === 1 ? "session" : "sessions"}`,
            onShow: () => {
              expand(group.key);
            },
          },
        }),
  }));
  return [...top, ...groups];
}

function labelOptions({ bootstrap, teamId, query }: Context): PickerOptions {
  return bootstrap.labels
    .filter((label) => label.teamId === teamId && matches(label.name, query))
    .map((label) => ({
      value: label.name,
      label: label.name,
      icon: <Swatch color={label.color} />,
    }));
}

function projectOptions({ bootstrap, query }: Context): PickerOptions {
  return [
    { value: noValue, label: "No project", icon: FolderX },
    ...bootstrap.projects
      .filter(({ archivedAt }) => archivedAt === null)
      .map((project) => ({
        value: project.slug,
        label: project.name,
        icon: <Swatch color={project.color} />,
      })),
  ].filter((option) => matches(option.label, query));
}

/** The options a picker of this kind lists for the typed query. */
export function pickerOptions(
  kind: SearchPickerKind,
  context: Context,
): PickerOptions {
  return kind === "assignee"
    ? assigneeOptions(context)
    : kind === "labels"
      ? labelOptions(context)
      : projectOptions(context);
}

export const pickerPlaceholder: Record<SearchPickerKind, string> = {
  assignee: "Assign to…",
  labels: "Add labels…",
  project: "Move to project…",
};
