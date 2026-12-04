import { useState } from "react";
import { Combobox } from "@shepherdjerred/console-ui";
import type { BootstrapData } from "#client/data/api.ts";
import { createLabel } from "#client/data/catalog-mutations.ts";
import {
  noValue,
  pickerOptions,
  pickerPlaceholder,
  type SearchPickerKind,
} from "./picker-items.tsx";
import { createPopupStore, pageScope, type PopupEntry } from "./popup-store.ts";

/**
 * What a searchable picker edits. Callers bind `pick` to one issue, a
 * selection or a form; the picker itself only knows values.
 */
export type SearchPickerRequest = {
  kind: SearchPickerKind;
  /** The control the picker opens from, and where focus returns. */
  anchor: HTMLElement;
  teamId: string;
  teamKey: string;
  /** The accessible name of the popup, e.g. "Assignee of AI-12". */
  title: string;
  /** Actor keys, label names or project slugs that are set now. */
  selected: readonly string[];
  /** Labels only some of several issues carry. */
  mixed?: readonly string[];
  /** Set a single value (null clears it) or toggle one label on or off. */
  pick: (value: string | null, add: boolean) => void;
};

type Open = PopupEntry<SearchPickerRequest>;
const pickers = createPopupStore<SearchPickerRequest>();

/** Open the one searchable picker, anchored to `request.anchor`. */
export function openSearchPicker(request: SearchPickerRequest) {
  pickers.open(request);
}

const labelColors = [
  "#e46169",
  "#f2994a",
  "#d9b44a",
  "#4cb782",
  "#5e9bd6",
  "#8b5cf6",
];

/** Creates the typed label in the request's team; its name is the value. */
async function createTeamLabel(teamKey: string, name: string) {
  const outcome = await createLabel({
    teamKey,
    name,
    color: labelColors[name.length % labelColors.length] ?? "#8b5cf6",
  });
  return outcome.ok ? { value: name, label: name } : undefined;
}

/** Labels: several toggle on and off from one opening. */
function LabelsPicker({
  entry,
  bootstrap,
  options,
}: {
  entry: Open;
  bootstrap: BootstrapData;
  options: (query: string) => ReturnType<typeof pickerOptions>;
}) {
  const { request } = entry;
  const [checked, setChecked] = useState<readonly string[]>(request.selected);
  const [mixed, setMixed] = useState<readonly string[]>(request.mixed ?? []);
  return (
    <Combobox
      multiple
      anchor={request.anchor}
      label={request.title}
      placeholder={pickerPlaceholder.labels}
      open={entry.open}
      onOpenChange={(open) => {
        if (!open) pickers.close(entry.id);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) pickers.forget(entry.id);
      }}
      numbered
      options={options}
      value={checked}
      mixed={mixed}
      onValueChange={(next) => {
        const added = next.find((name) => !checked.includes(name));
        const removed = checked.find((name) => !next.includes(name));
        const value = added ?? removed ?? next.find((n) => mixed.includes(n));
        if (value === undefined) return;
        setChecked(next);
        setMixed((known) => known.filter((name) => name !== value));
        request.pick(value, removed === undefined);
      }}
      createLabel={(name) => `Create label “${name}”`}
      {...(bootstrap.writesEnabled
        ? {
            onCreate: (name: string) => createTeamLabel(request.teamKey, name),
          }
        : {})}
    />
  );
}

function SearchPicker({
  entry,
  bootstrap,
}: {
  entry: Open;
  bootstrap: BootstrapData;
}) {
  const { request } = entry;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const options = (query: string) =>
    pickerOptions(request.kind, {
      bootstrap,
      teamId: request.teamId,
      query,
      expanded,
      expand: (group) => {
        setExpanded((known) => new Set([...known, group]));
      },
    });
  if (request.kind === "labels") {
    return (
      <LabelsPicker entry={entry} bootstrap={bootstrap} options={options} />
    );
  }
  return (
    <Combobox
      anchor={request.anchor}
      label={request.title}
      placeholder={pickerPlaceholder[request.kind]}
      open={entry.open}
      onOpenChange={(open) => {
        if (!open) pickers.close(entry.id);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) pickers.forget(entry.id);
      }}
      numbered
      options={options}
      value={request.selected[0] ?? noValue}
      onValueChange={(value: string) => {
        request.pick(value === noValue ? null : value, true);
      }}
    />
  );
}

/**
 * Renders the searchable picker every row, card, panel and bar opens, when
 * it was opened within this host's scope: the page, or one dialog.
 */
export function SearchPickerHost({
  bootstrap,
  scope = pageScope,
}: {
  bootstrap: BootstrapData;
  scope?: string;
}) {
  const entry = pickers.useEntry(scope);
  return entry === undefined ? null : (
    <SearchPicker key={entry.id} entry={entry} bootstrap={bootstrap} />
  );
}
