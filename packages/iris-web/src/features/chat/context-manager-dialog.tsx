import { useQuery } from "@tanstack/react-query";
import { ContextMeterBar } from "#src/features/chat/context-meter-bar.tsx";
import { SheetModalDialog } from "#src/features/mobile/mobile-sheet.tsx";
import { SettingsBillingSection } from "#src/features/shell/settings-billing.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

export function UsageDialog({
  open,
  sessionId,
  onClose,
}: {
  readonly open: boolean;
  readonly sessionId: string;
  readonly onClose: () => void;
}) {
  const isChatSession =
    sessionId !== "new" && sessionId !== "library" && sessionId !== "brain";
  const trpc = useTRPC();
  const inspectQuery = useQuery({
    ...trpc.context.inspect.queryOptions({ sessionId }),
    enabled: open && isChatSession,
  });

  return (
    <SheetModalDialog
      open={open}
      title="Usage"
      titleId="iris-usage-title"
      closeLabel="Close usage"
      className="iris-usage-dialog iris-sheet-modal"
      onClose={onClose}
    >
      {isChatSession ? (
        <>
          <section
            className="iris-usage-section"
            aria-label="Conversation context"
          >
            <div className="iris-billing-head">
              <h2 className="iris-settings-legend" style={{ margin: 0 }}>
                Conversation context
              </h2>
            </div>
            <ContextMeterBar inspectData={inspectQuery.data} />
          </section>
          <hr className="iris-ui-divider" />
        </>
      ) : null}
      <SettingsBillingSection open={open} />
    </SheetModalDialog>
  );
}
