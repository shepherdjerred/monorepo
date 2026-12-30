import { Banner, Button } from "@shepherdjerred/console-ui";
import { z } from "zod";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type DraftValues = Readonly<Record<string, string>>;

const FormDraftSchema = z.record(z.string(), z.string());
const DRAFT_PREFIX = "experiments.draft.";

function draftKey(experimentId?: string): string {
  return experimentId === undefined
    ? `${DRAFT_PREFIX}new`
    : `${DRAFT_PREFIX}edit.${experimentId}`;
}

function actionKey(
  experimentId: string,
  action: "evidence" | "review",
): string {
  return `${DRAFT_PREFIX}${action}.${experimentId}`;
}

function resolveSessionStorage(): DraftStorage | null {
  try {
    return "sessionStorage" in globalThis ? globalThis.sessionStorage : null;
  } catch {
    return null;
  }
}

function read(
  key: string,
  storage: DraftStorage | null = resolveSessionStorage(),
): DraftValues | undefined {
  if (storage === null) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    const parsed = FormDraftSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // Fall through and drop unparseable browser storage data.
  }
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage cleanup errors when sessionStorage is restricted.
  }
  return undefined;
}

function write(
  key: string,
  values: DraftValues,
  baseline: DraftValues = {},
  storage: DraftStorage | null = resolveSessionStorage(),
): void {
  if (storage === null) return;
  const keys = new Set([...Object.keys(values), ...Object.keys(baseline)]);
  let dirty = false;
  for (const field of keys) {
    if ((values[field] ?? "") !== (baseline[field] ?? "")) {
      dirty = true;
      break;
    }
  }
  try {
    if (!dirty) {
      storage.removeItem(key);
      return;
    }
    storage.setItem(key, JSON.stringify(values));
  } catch {
    // Ignore quota or privacy-mode storage errors; form remains usable.
  }
}

function clear(
  key: string,
  storage: DraftStorage | null = resolveSessionStorage(),
): void {
  if (storage === null) return;
  try {
    storage.removeItem(key);
  } catch {
    // Ignore storage errors when sessionStorage is restricted.
  }
}

function fromFormData(form: FormData): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") {
      result[name] = value;
    }
  }
  return result;
}

function merge(
  previous: DraftValues | undefined,
  current: DraftValues,
  override?: { readonly name: string; readonly value: string | undefined },
): Record<string, string> {
  const combined: Record<string, string> = { ...previous, ...current };
  if (override === undefined) return combined;
  if (override.value === undefined) {
    return Object.fromEntries(
      Object.entries(combined).filter(([name]) => name !== override.name),
    );
  }
  return { ...combined, [override.name]: override.value };
}

function RestoredBanner({
  onDiscard,
}: {
  readonly onDiscard: () => void;
}): React.JSX.Element {
  return (
    <Banner
      severity="info"
      role="status"
      actions={
        <Button type="button" onClick={onDiscard}>
          Discard draft
        </Button>
      }
    >
      Restored unsaved draft from this session.
    </Banner>
  );
}

export const formDrafts = {
  draftKey,
  actionKey,
  read,
  write,
  clear,
  fromFormData,
  merge,
  Banner: RestoredBanner,
} as const;
