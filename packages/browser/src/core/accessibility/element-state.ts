import type { ElementState } from "#contract/accessibility-schemas.ts";
import {
  BrowserOperationError,
  type ElementAddress,
  type ManagedTab,
} from "#core/types.ts";
import type { CDPSession } from "patchright-core";
import { z } from "zod";
import { callOnElement } from "./cdp.ts";
import {
  READ_ATTRIBUTE,
  READ_ENABLED,
  READ_VISIBLE,
} from "./page-functions.ts";
import { resolveElement } from "./read-page.ts";
import { openAccessibility } from "./snapshot.ts";

const FlagSchema = z.boolean().nullable();
const AttributeSchema = z.object({ value: z.string().nullable() }).nullable();

async function readOnScreen(
  cdp: CDPSession,
  element: ElementAddress,
): Promise<boolean | undefined> {
  let border: readonly number[];
  try {
    const { model } = await cdp.send("DOM.getBoxModel", {
      backendNodeId: element.backendNodeId,
    });
    border = model.border;
  } catch {
    // No box: whether it is on screen was not measured, which is not "no".
    return undefined;
  }
  const { cssLayoutViewport } = await cdp.send("Page.getLayoutMetrics");
  const xs = border.filter((_, index) => index % 2 === 0);
  const ys = border.filter((_, index) => index % 2 === 1);
  return (
    Math.max(...xs) > 0 &&
    Math.max(...ys) > 0 &&
    Math.min(...xs) < cssLayoutViewport.clientWidth &&
    Math.min(...ys) < cssLayoutViewport.clientHeight
  );
}

/** Reads one element's state. A missing element is an error, never "false". */
export async function readElementState(
  tab: ManagedTab,
  options: { readonly target: string; readonly attribute?: string | undefined },
): Promise<ElementState> {
  const cdp = await openAccessibility(tab);
  const element = await resolveElement(cdp, tab, {
    target: options.target,
    purpose: "read",
  });
  const visible = FlagSchema.parse(
    await callOnElement(cdp, element, READ_VISIBLE),
  );
  const enabled = FlagSchema.parse(
    await callOnElement(cdp, element, READ_ENABLED),
  );
  if (visible === null || enabled === null) {
    throw new BrowserOperationError({
      code: "not_an_element",
      status: 422,
      message: "The target is text; use the element that contains it",
      dispatched: false,
    });
  }
  const attribute =
    options.attribute === undefined
      ? null
      : AttributeSchema.parse(
          await callOnElement(cdp, element, READ_ATTRIBUTE, {
            args: [options.attribute],
          }),
        );
  const onScreen = await readOnScreen(cdp, element);
  return {
    visible,
    ...(onScreen === undefined ? {} : { onScreen }),
    enabled,
    attributeValue: attribute?.value ?? null,
  };
}
