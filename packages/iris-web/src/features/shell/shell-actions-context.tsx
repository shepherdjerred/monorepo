import { createContext, useContext, type ReactNode } from "react";

type ShellActionsValue = {
  readonly openApprovals: () => void;
};

const ShellActionsContext = createContext<ShellActionsValue>({
  openApprovals: () => {
    // No-op outside AppShell.
  },
});

export function ShellActionsProvider({
  onOpenApprovals,
  children,
}: {
  readonly onOpenApprovals: () => void;
  readonly children: ReactNode;
}) {
  return (
    <ShellActionsContext.Provider value={{ openApprovals: onOpenApprovals }}>
      {children}
    </ShellActionsContext.Provider>
  );
}

export function useOpenApprovals(): () => void {
  return useContext(ShellActionsContext).openApprovals;
}
