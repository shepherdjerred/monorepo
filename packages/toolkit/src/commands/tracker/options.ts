import { parseArgs } from "node:util";
import { z } from "zod";

const string = { type: "string" } as const;
const boolean = { type: "boolean", default: false } as const;
const multiple = { type: "string", multiple: true } as const;
export function parseTrackerArgs(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: boolean,
      url: string,
      "actor-key": string,
      "actor-kind": string,
      "actor-name": string,
      team: string,
      state: multiple,
      label: multiple,
      project: string,
      priority: string,
      kind: multiple,
      urgency: multiple,
      impact: multiple,
      effort: multiple,
      assignee: string,
      creator: string,
      "include-archived": boolean,
      "all-states": boolean,
      limit: string,
      cursor: string,
      sort: string,
      "sort-dir": string,
      title: string,
      description: string,
      "description-file": string,
      "add-label": multiple,
      "remove-label": multiple,
      archive: boolean,
      unarchive: boolean,
      "expected-revision": string,
      parent: string,
      due: string,
      "due-before": string,
      "due-after": string,
      overdue: boolean,
      today: string,
      icon: string,
      body: string,
      "body-file": string,
      note: string,
      type: string,
      color: string,
      name: string,
      "input-json": string,
      mutation: boolean,
      remove: boolean,
    },
  });
}
export type TrackerOptions = ReturnType<typeof parseTrackerArgs>["values"];
export function required(value: string | undefined, label: string): string {
  if (value === undefined || value === "")
    throw new Error(`${label} is required`);
  return value;
}
export function integer(value: string | undefined): number | undefined {
  return value === undefined
    ? undefined
    : z.coerce.number().int().nonnegative().parse(value);
}
/** `none` clears an optional reference; anything else is passed through. */
export function clearable(
  value: string | undefined,
  none = "none",
): string | null | undefined {
  return value === none ? null : value;
}
function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}
/** The calendar day on this machine, for filters relative to "today". */
export function localToday(now = new Date()): string {
  return `${String(now.getFullYear())}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
}
export async function textInput(
  value: string | undefined,
  file: string | undefined,
): Promise<string | undefined> {
  if (value !== undefined && file !== undefined)
    throw new Error("Use inline text or a file, not both");
  return file === undefined ? value : Bun.file(file).text();
}
