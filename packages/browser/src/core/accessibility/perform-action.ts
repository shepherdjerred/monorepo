import type { CDPSession, Page } from "patchright-core";
import { z } from "zod";
import type { ActionInput } from "#contract/schemas.ts";
import { BrowserOperationError, type ElementAddress } from "#core/types.ts";
import { typingDelayMs } from "#engine/humanize.ts";
import { callOnElement, staleElementError } from "./cdp.ts";
import {
  CAN_CLICK,
  CLICK_ONCE,
  FILL_VALUE,
  SELECT_OPTION,
} from "./page-functions.ts";
import { clickElement, moveOnto } from "./pointer.ts";

const DEFAULT_SCROLL = 120;

const MODIFIERS: Readonly<Record<string, string>> = {
  alt: "Alt",
  option: "Alt",
  ctrl: "Control",
  control: "Control",
  meta: "Meta",
  cmd: "Meta",
  command: "Meta",
  shift: "Shift",
};

export function invalid(code: string, message: string): BrowserOperationError {
  return new BrowserOperationError({
    code,
    status: 400,
    message,
    dispatched: false,
  });
}

/** Accepts one key or a chord such as `Shift+Tab`. */
function keyChord(raw: string): string {
  if (raw === "+" || !raw.includes("+")) return raw;
  const parts = raw.split("+");
  const key = parts.pop();
  const modifiers = parts.map((part) => MODIFIERS[part.trim().toLowerCase()]);
  if (key === undefined || key.trim() === "" || modifiers.includes(undefined)) {
    throw invalid("invalid_key", `"${raw}" is not a key or chord`);
  }
  return [...modifiers, key.trim()].join("+");
}

export type ActionRun = {
  readonly cdp: CDPSession;
  readonly page: Page;
  readonly input: ActionInput;
  readonly element: ElementAddress | null;
  readonly humanize: boolean;
  readonly markDispatched: () => void;
};

function requireElement(run: ActionRun): ElementAddress {
  if (run.element === null) throw staleElementError("element");
  return run.element;
}

async function focusElement(run: ActionRun): Promise<void> {
  try {
    await run.cdp.send("DOM.focus", {
      backendNodeId: requireElement(run).backendNodeId,
    });
  } catch (error) {
    throw new BrowserOperationError({
      code: "not_focusable",
      status: 422,
      message: `action ${run.input.kind}: element is not focusable`,
      retryable: true,
      dispatched: false,
      cause: error,
    });
  }
}

const EntryOutcomeSchema = z.enum([
  "filled",
  "selected",
  "changed_by_page",
  "not_fillable",
  "not_editable",
  "not_a_select",
  "no_match",
]);

/** Runs a page function that either enters a value or says why it did not. */
async function enterValue(
  run: ActionRun,
  functionDeclaration: string,
  value: string,
): Promise<string | undefined> {
  const element = requireElement(run);
  run.markDispatched();
  const outcome = EntryOutcomeSchema.parse(
    await callOnElement(run.cdp, element, functionDeclaration, {
      args: [value],
      userGesture: true,
    }),
  );
  if (outcome === "filled" || outcome === "selected") return undefined;
  if (outcome === "changed_by_page") {
    return "the page changed the entered value; read it back or use type";
  }
  throw new BrowserOperationError({
    code: outcome,
    status: 422,
    message: `action ${run.input.kind}: ${outcome.replaceAll("_", " ")}`,
    dispatched: false,
  });
}

async function pressKey(run: ActionRun, chord: string): Promise<void> {
  if (run.element !== null) await focusElement(run);
  run.markDispatched();
  try {
    await run.page.keyboard.press(chord);
  } catch (error) {
    if (error instanceof Error && /Unknown key/u.test(error.message)) {
      throw invalid("invalid_key", `"${chord}" is not a known key`);
    }
    throw error;
  }
}

async function scroll(run: ActionRun): Promise<void> {
  const { input, page, cdp } = run;
  if (run.element !== null) {
    await cdp.send("DOM.scrollIntoViewIfNeeded", {
      backendNodeId: run.element.backendNodeId,
    });
    return;
  }
  const givenX = input.scrollX ?? input.deltaX;
  const givenY = input.scrollY ?? input.deltaY;
  const x = givenX ?? 0;
  const y = givenY ?? (givenX === undefined ? DEFAULT_SCROLL : 0);
  if (x === 0 && y === 0) {
    throw invalid("invalid_action", "scroll needs a distance other than zero");
  }
  const { cssLayoutViewport } = await cdp.send("Page.getLayoutMetrics");
  await page.mouse.move(
    cssLayoutViewport.clientWidth / 2,
    cssLayoutViewport.clientHeight / 2,
  );
  run.markDispatched();
  await page.mouse.wheel(x, y);
}

async function click(run: ActionRun): Promise<void> {
  const element = requireElement(run);
  if (run.input.submit !== true) {
    await clickElement(run.cdp, {
      page: run.page,
      element,
      humanize: run.humanize,
      onDispatch: run.markDispatched,
    });
    return;
  }
  if ((await callOnElement(run.cdp, element, CAN_CLICK)) !== true) {
    throw new BrowserOperationError({
      code: "submit_target_not_found",
      status: 404,
      message: "The submit control is no longer on the page",
      dispatched: false,
    });
  }
  run.markDispatched();
  await callOnElement(run.cdp, element, CLICK_ONCE, { userGesture: true });
}

/** The text to enter. An empty string is allowed here; it clears a field. */
function requireText(
  run: ActionRun,
  code: "missing_text" | "missing_fill_text",
): string {
  const { kind, text, value } = run.input;
  const given = kind === "select" ? (value ?? text) : (text ?? value);
  if (given === undefined)
    throw invalid(code, `${kind} requires text or value`);
  return given;
}

async function pressRequestedKey(run: ActionRun): Promise<void> {
  const key = run.input.key ?? run.input.text;
  if (key === undefined || key === "") {
    throw invalid("invalid_key", "press requires a key");
  }
  await pressKey(run, keyChord(key));
}

async function typeText(run: ActionRun): Promise<void> {
  const text = requireText(run, "missing_text");
  if (text === "") throw invalid("missing_text", "type requires text");
  await focusElement(run);
  run.markDispatched();
  await run.page.keyboard.type(
    text,
    run.humanize ? { delay: typingDelayMs() } : {},
  );
}

/** Performs the action once. Returns a warning when the page altered it. */
export async function performAction(
  run: ActionRun,
): Promise<string | undefined> {
  const { input } = run;
  switch (input.kind) {
    case "click":
      await click(run);
      return undefined;
    case "hover":
      await moveOnto(run.cdp, {
        page: run.page,
        kind: "hover",
        element: requireElement(run),
        humanize: run.humanize,
      });
      return undefined;
    case "focus":
      await focusElement(run);
      return undefined;
    case "scroll":
      await scroll(run);
      return undefined;
    case "press":
      await pressRequestedKey(run);
      return undefined;
    case "type":
      await typeText(run);
      return undefined;
    case "select":
      return enterValue(run, SELECT_OPTION, requireText(run, "missing_text"));
    case "fill": {
      const text = requireText(run, "missing_fill_text");
      const warning = await enterValue(run, FILL_VALUE, text);
      if (input.submit === true) await run.page.keyboard.press("Enter");
      return warning;
    }
    case "dblclick":
    case "check":
    case "uncheck":
      throw invalid("unsupported_action", `${input.kind} cannot be checked`);
  }
}
