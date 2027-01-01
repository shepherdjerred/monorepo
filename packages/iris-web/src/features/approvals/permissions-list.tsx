import type { Permission } from "@shepherdjerred/iris-protocol/permissions";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { ApprovalKindIcon } from "#src/features/approvals/approval-field-utils.tsx";
import { describeApprovalError } from "#src/features/approvals/passkey.ts";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

function formatDay(iso: string): string {
  return DAY_FORMAT.format(new Date(iso));
}

function PermissionRow({
  permission,
  chatLabel,
  isBusy,
  onTurnOff,
}: {
  readonly permission: Permission;
  readonly chatLabel: string;
  readonly isBusy: boolean;
  readonly onTurnOff: () => void;
}) {
  const { label, expiresAt, lastUsedAt } = permission;
  return (
    <li className="iris-approval-card iris-permission">
      <div>
        <div className="iris-approval-meta-row">
          <span className="iris-approval-kind-icon" aria-hidden="true">
            <ApprovalKindIcon kind={permission.kind} size={13} />
          </span>
          <span className="iris-approval-title">
            {permission.kind === "login" ? `Sign in to ${label}` : label}
          </span>
        </div>
        <p className="iris-approval-hint">
          {[
            chatLabel,
            expiresAt === null
              ? "until you turn it off"
              : `until ${formatDay(expiresAt)}`,
            lastUsedAt === null
              ? "not used yet"
              : `last used ${formatDay(lastUsedAt)}`,
          ].join(" · ")}
        </p>
      </div>
      <button
        type="button"
        className="iris-btn iris-btn-ghost-danger iris-btn-sm"
        aria-label={`Turn off ${label} for ${chatLabel}`}
        disabled={isBusy}
        onClick={onTurnOff}
      >
        <Trash2 size={14} aria-hidden="true" /> Turn off
      </button>
    </li>
  );
}

/** Everything Iris may do without asking again. */
export function PermissionsList({
  labelForChat,
}: {
  readonly labelForChat: (chatId: string) => string;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  const query = useQuery({
    ...trpc.approvals.listPermissions.queryOptions(),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
  const turnOff = useMutation({
    mutationFn: (permissionId: string) =>
      client.approvals.revoke.mutate({ permissionId }),
    onSuccess: async () => {
      announceStatus("Turned off.");
      await queryClient.invalidateQueries({
        queryKey: trpc.approvals.listPermissions.queryKey(),
      });
    },
  });

  return (
    <>
      {turnOff.isError ? (
        <p className="iris-error-banner" role="alert">
          Could not turn that off: {turnOff.error.message}
        </p>
      ) : null}
      <LoadingBlock
        values={{ permissions: Loaded.fromQuery(query) }}
        fallback={<p className="iris-message-meta">Loading…</p>}
        renderError={(errors) => (
          <p className="iris-error-banner" role="alert">
            Could not load this list: {describeApprovalError(errors[0].error)}
          </p>
        )}
      >
        {({ permissions }, meta) => (
          <>
            {meta.errors.length > 0 ? (
              <p className="iris-message-meta" role="status">
                This list may be out of date.
              </p>
            ) : null}
            {permissions.length === 0 ? (
              <p className="iris-message-meta">
                Iris asks every time. Longer approvals show up here.
              </p>
            ) : (
              <ul className="iris-task-items">
                {permissions.map((permission) => (
                  <PermissionRow
                    key={permission.id}
                    permission={permission}
                    chatLabel={
                      permission.chatId === null
                        ? "All chats"
                        : labelForChat(permission.chatId)
                    }
                    isBusy={turnOff.isPending}
                    onTurnOff={() => {
                      turnOff.mutate(permission.id);
                    }}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </LoadingBlock>
    </>
  );
}
