import { createContext } from "react";
import type { LineRange } from "#client/lib/doc-diff.ts";
import { noop } from "#client/lib/noop.ts";
import type { LightboxContent } from "#client/viewers/diagram-lightbox.tsx";
import type { ViewerStateBridge } from "#client/viewers/types.ts";

export type MarkdownRenderContextValue = {
  readonly documentUrl: string | null;
  readonly prefix: string | null;
  readonly onViewChange: () => void;
  readonly ranges: readonly LineRange[];
  readonly commentMode: boolean;
  readonly state: ViewerStateBridge | null;
  readonly onOpenLightbox: (content: LightboxContent) => void;
  readonly enableWorkbookEditing?: boolean;
};

export const MarkdownRenderContext = createContext<MarkdownRenderContextValue>({
  documentUrl: null,
  prefix: null,
  onViewChange: noop,
  ranges: [],
  commentMode: false,
  state: null,
  onOpenLightbox: noop,
});
