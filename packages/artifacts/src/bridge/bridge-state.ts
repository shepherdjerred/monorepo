const MAX_MESSAGE = 500;
const AUTOSAVE_DEBOUNCE_MS = 350;
const STATE_FORM_SELECTOR = "form[data-artifacts-state]";
const SKIPPED_INPUTS = new Set(["button", "submit", "reset", "file"]);

export type StateMeta = {
  readonly revision: number;
  readonly submittedRev: number | null;
};
export type StateListener = (
  data: Record<string, unknown>,
  meta: StateMeta,
) => void;

type SendFn = (message: Record<string, unknown>) => void;

function field(data: unknown, key: string): unknown {
  return typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;
}

function clonePlainObject(source: unknown): Record<string, unknown> {
  if (typeof source !== "object" || source === null || Array.isArray(source)) {
    return {};
  }
  try {
    const cloned: unknown = structuredClone(source);
    return typeof cloned === "object" &&
      cloned !== null &&
      !Array.isArray(cloned)
      ? Object.fromEntries(Object.entries(cloned))
      : {};
  } catch {
    return {};
  }
}

function countCheckboxes(form: HTMLFormElement): Map<string, number> {
  const counts = new Map<string, number>();
  for (const el of form.elements) {
    if (
      el instanceof HTMLInputElement &&
      el.type === "checkbox" &&
      el.name !== ""
    ) {
      counts.set(el.name, (counts.get(el.name) ?? 0) + 1);
    }
  }
  return counts;
}

function readInput(
  el: HTMLInputElement,
  counts: Map<string, number>,
  multi: Map<string, string[]>,
  out: Map<string, unknown>,
): void {
  if (el.name === "" || el.disabled || SKIPPED_INPUTS.has(el.type)) return;
  if (el.type === "checkbox") {
    if ((counts.get(el.name) ?? 0) <= 1) {
      out.set(el.name, el.checked);
      return;
    }
    const list = multi.get(el.name) ?? [];
    if (el.checked) list.push(el.value);
    multi.set(el.name, list);
    return;
  }
  if (el.type === "radio") {
    if (el.checked) out.set(el.name, el.value);
    return;
  }
  const num =
    el.value === ""
      ? null
      : Number.isFinite(el.valueAsNumber)
        ? el.valueAsNumber
        : el.value;
  out.set(el.name, el.type === "number" ? num : el.value);
}

function collectFormData(form: HTMLFormElement): Record<string, unknown> {
  const out = new Map<string, unknown>();
  const counts = countCheckboxes(form);
  const multi = new Map<string, string[]>();
  for (const el of form.elements) {
    if (el instanceof HTMLInputElement) readInput(el, counts, multi, out);
    else if (
      el instanceof HTMLTextAreaElement &&
      el.name !== "" &&
      !el.disabled
    ) {
      out.set(el.name, el.value);
    } else if (
      el instanceof HTMLSelectElement &&
      el.name !== "" &&
      !el.disabled
    ) {
      out.set(
        el.name,
        el.multiple
          ? Array.from(el.selectedOptions, (opt) => opt.value)
          : el.value,
      );
    }
  }
  for (const [name, values] of multi) out.set(name, values);
  return Object.fromEntries(out);
}

function hydrateInput(el: HTMLInputElement, raw: unknown, count: number): void {
  if (el.type === "checkbox") {
    el.checked =
      count > 1 ? Array.isArray(raw) && raw.includes(el.value) : Boolean(raw);
    return;
  }
  if (el.type === "radio") {
    el.checked = typeof raw === "string" && el.value === raw;
    return;
  }
  if (document.activeElement === el) return;
  el.value =
    typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
}

function hydrateSelect(el: HTMLSelectElement, raw: unknown): void {
  if (el.multiple) {
    const selected = Array.isArray(raw) ? raw : [];
    for (const opt of el.options) opt.selected = selected.includes(opt.value);
    return;
  }
  if (typeof raw === "string") el.value = raw;
}

function hydrateElement(
  el: Element,
  data: Record<string, unknown>,
  counts: Map<string, number>,
): void {
  if (
    el instanceof HTMLInputElement &&
    el.name !== "" &&
    Object.hasOwn(data, el.name)
  ) {
    hydrateInput(el, Reflect.get(data, el.name), counts.get(el.name) ?? 0);
    return;
  }
  if (
    el instanceof HTMLTextAreaElement &&
    el.name !== "" &&
    Object.hasOwn(data, el.name) &&
    document.activeElement !== el
  ) {
    const raw = Reflect.get(data, el.name);
    el.value = typeof raw === "string" ? raw : "";
    return;
  }
  if (
    el instanceof HTMLSelectElement &&
    el.name !== "" &&
    Object.hasOwn(data, el.name)
  ) {
    hydrateSelect(el, Reflect.get(data, el.name));
  }
}

function stateFormOf(target: EventTarget | null): HTMLFormElement | null {
  if (!(target instanceof Element)) return null;
  const form = target.closest(STATE_FORM_SELECTOR);
  return form instanceof HTMLFormElement ? form : null;
}

/**
 * In-frame state manager for `<form data-artifacts-state>` auto-binding and
 * `window.artifacts.state`. Runs inside the opaque-origin iframe via the
 * host-transferred `MessagePort`.
 */
export function createBridgeState(options: {
  readonly send: SendFn;
  readonly isConnected: () => boolean;
}) {
  const { send, isConnected } = options;

  let stateData: Record<string, unknown> = {};
  let stateRevision = 0;
  let stateSubmittedRev: number | null = null;
  let stateHydrated = false;
  let hadPersistedState = false;
  let stateAnnounced = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingForms = new Set<HTMLFormElement>();
  const stateListeners = new Set<StateListener>();

  function announceReady(): void {
    if (stateAnnounced || !isConnected()) return;
    stateAnnounced = true;
    send({ t: "stateReady" });
  }

  function sendSubmit(summary: string | undefined): void {
    if (summary === undefined) send({ t: "stateSubmit" });
    else send({ t: "stateSubmit", summary });
  }

  function hydrateAllForms(): void {
    if (!("querySelectorAll" in document)) return;
    const forms = document.querySelectorAll(STATE_FORM_SELECTOR);
    if (forms.length > 0) announceReady();
    if (!stateHydrated) return;
    const empty = Object.keys(stateData).length === 0;
    for (const node of forms) {
      if (!(node instanceof HTMLFormElement)) continue;
      if (empty) {
        if (hadPersistedState) node.reset();
        continue;
      }
      const counts = countCheckboxes(node);
      for (const el of node.elements) hydrateElement(el, stateData, counts);
    }
    if (empty) hadPersistedState = false;
  }

  function emitStateSet(
    saveMode: "replace" | "patch",
    data: Record<string, unknown>,
  ): void {
    announceReady();
    const cleaned = clonePlainObject(data);
    stateData = saveMode === "replace" ? cleaned : { ...stateData, ...cleaned };
    if (Object.keys(stateData).length > 0) hadPersistedState = true;
    send({ t: "stateSet", mode: saveMode, data: cleaned });
  }

  function flushPendingForms(): void {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (pendingForms.size === 0) return;
    const merged = new Map<string, unknown>();
    for (const form of pendingForms) {
      for (const [key, value] of Object.entries(collectFormData(form))) {
        merged.set(key, value);
      }
    }
    pendingForms.clear();
    emitStateSet("patch", Object.fromEntries(merged));
  }

  function scheduleFormSave(form: HTMLFormElement, immediate: boolean): void {
    pendingForms.add(form);
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (immediate) flushPendingForms();
    else saveTimer = setTimeout(flushPendingForms, AUTOSAVE_DEBOUNCE_MS);
  }

  function onFormInput(event: Event): void {
    const form = stateFormOf(event.target);
    if (form !== null) scheduleFormSave(form, false);
  }

  function onFormChange(event: Event): void {
    const form = stateFormOf(event.target);
    if (form !== null) scheduleFormSave(form, true);
  }

  function onFormSubmit(event: Event): void {
    const form = stateFormOf(event.target);
    if (form === null) return;
    event.preventDefault();
    pendingForms.add(form);
    flushPendingForms();
    const raw = form.dataset["artifactsSummary"]?.trim();
    sendSubmit(
      raw !== undefined && raw !== "" ? raw.slice(0, MAX_MESSAGE) : undefined,
    );
  }

  function notifyListeners(): void {
    const meta: StateMeta = {
      revision: stateRevision,
      submittedRev: stateSubmittedRev,
    };
    for (const listener of stateListeners) {
      try {
        listener(clonePlainObject(stateData), meta);
      } catch (error) {
        send({
          t: "error",
          message: (error instanceof Error
            ? error.message
            : String(error)
          ).slice(0, MAX_MESSAGE),
        });
      }
    }
  }

  function flushAllForms(): void {
    if ("querySelectorAll" in document) {
      for (const node of document.querySelectorAll(STATE_FORM_SELECTOR)) {
        if (node instanceof HTMLFormElement) pendingForms.add(node);
      }
    }
    flushPendingForms();
  }

  function installApi(): void {
    const stateApi = Object.freeze({
      get: () => clonePlainObject(stateData),
      set(next: Record<string, unknown>): void {
        emitStateSet("replace", next);
      },
      patch(partial: Record<string, unknown>): void {
        emitStateSet("patch", partial);
      },
      onChange(listener: StateListener): () => void {
        announceReady();
        stateListeners.add(listener);
        if (stateHydrated) {
          listener(clonePlainObject(stateData), {
            revision: stateRevision,
            submittedRev: stateSubmittedRev,
          });
        }
        return () => {
          stateListeners.delete(listener);
        };
      },
      submit(submitOptions?: { readonly summary?: string }): void {
        announceReady();
        flushAllForms();
        const raw = submitOptions?.summary?.trim();
        sendSubmit(
          raw !== undefined && raw !== ""
            ? raw.slice(0, MAX_MESSAGE)
            : undefined,
        );
      },
    });
    Reflect.set(globalThis, "artifacts", Object.freeze({ state: stateApi }));
  }

  return {
    installApi,
    hydrateAllForms,
    attachFormListeners(): void {
      globalThis.addEventListener("input", onFormInput, true);
      globalThis.addEventListener("change", onFormChange, true);
      globalThis.addEventListener("submit", onFormSubmit, true);
      globalThis.addEventListener("pagehide", flushPendingForms);
    },
    handleState(data: unknown): void {
      stateData = clonePlainObject(field(data, "data"));
      const rev = field(data, "revision");
      stateRevision = typeof rev === "number" ? rev : 0;
      const sub = field(data, "submittedRev");
      stateSubmittedRev = typeof sub === "number" ? sub : null;
      if (stateRevision > 0 || Object.keys(stateData).length > 0) {
        hadPersistedState = true;
      }
      stateHydrated = true;
      hydrateAllForms();
      notifyListeners();
    },
    handleStateAck(data: unknown): void {
      const rev = field(data, "revision");
      if (typeof rev === "number") stateRevision = rev;
      if (typeof CustomEvent !== "function") return;
      globalThis.dispatchEvent(
        new CustomEvent("artifacts:state-ack", {
          detail: {
            ok: field(data, "ok") === true,
            revision: typeof rev === "number" ? rev : null,
            error: field(data, "error"),
          },
        }),
      );
    },
  };
}
