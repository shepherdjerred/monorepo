import { createContext, type ReactElement, type ReactNode } from "react";

/**
 * What the layer opens from: either one rendered element, or an element the
 * page rendered itself. The second is how one delegated script serves many
 * server-rendered triggers: the tooltip attaches its listeners and ARIA
 * attributes to the element and removes them again when it unmounts.
 */
export type RichTooltipTrigger =
  | {
      /**
       * The trigger: one element that takes a ref and DOM event handlers. It
       * is not wrapped, so a link stays a link and a button stays a button.
       */
      children: ReactElement;
      triggerElement?: undefined;
    }
  | { children?: undefined; triggerElement: HTMLElement };

export type RichTooltipProps = {
  /** The layer's body. A tooltip never fetches; the body does its own loading. */
  content: ReactNode;
  /** Names the layer for assistive technology and the sheet. */
  label: string;
  /** Start open, for a tooltip that is shown in place. */
  defaultOpen?: boolean;
  /**
   * Called when the reader settles on the trigger or its layer, which is
   * earlier than the layer opening. Return a function to cancel the intent if
   * the layer never opens or has closed again.
   */
  onIntent?: () => (() => void) | undefined;
  /**
   * `auto` opens the layer on hover and focus, and a bottom sheet on a phone.
   * `popover` and `sheet` pin one or the other.
   */
  presentation?: "auto" | "popover" | "sheet";
} & RichTooltipTrigger;

/** What a layer exposes to the layers it contains. */
export type LayerContextValue = {
  /** The element a child layer sits beside. */
  contentElement: () => HTMLElement | null;
  childEngaged: (id: string, engaged: boolean) => void;
};

export const LayerContext = createContext<LayerContextValue | undefined>(
  undefined,
);

export type SheetEntry = { label: string; content: ReactNode };

/** Present inside a bottom sheet, where a part replaces the sheet's content. */
export const SheetContext = createContext<
  { push: (entry: SheetEntry) => void } | undefined
>(undefined);
