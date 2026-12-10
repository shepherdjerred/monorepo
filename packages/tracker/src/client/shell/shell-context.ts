import { createContext, useContext } from "react";
import type { BootstrapData } from "#client/data/api.ts";
import type { IssuePages } from "#client/issues/issue-list-query.ts";
import type { IssuePrefill } from "#client/issues/issue-form.tsx";
import type { View } from "./route.ts";

/** What the persistent layout shares with the routed page beneath it. */
export type ShellContext = {
  bootstrap: BootstrapData;
  teamKey: string;
  view: View;
  /** The issues of the view, as far as they have been paged in. */
  list: IssuePages;
  /** The issue the keyboard selection rests on, if any. */
  current: string | undefined;
  setCurrent: (identifier: string) => void;
  openPeek: (identifier: string) => void;
  /** Open the New issue dialog, optionally with fields filled in. */
  create: (prefill?: IssuePrefill) => void;
  /** The list the bulk selection belongs to. */
  selectionScope: string;
};

/** Provided by the shell around the routed page, once the workspace loaded. */
export const ShellProvider = createContext<ShellContext | undefined>(undefined);

export function useShell() {
  const context = useContext(ShellProvider);
  if (context === undefined) {
    throw new Error("A routed page renders inside the shell");
  }
  return context;
}
