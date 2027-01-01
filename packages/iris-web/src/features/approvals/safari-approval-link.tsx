import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { buildVaultDeepLink } from "#src/features/approvals/vault-links.ts";
import { useTRPC } from "#src/sync/trpc.ts";

/**
 * Iris for iPhone can't ask for a passkey, so the person approves in Safari.
 * The app opens the vault's links there, and the vault sends Safari back to
 * this request in Iris.
 */
export function SafariApprovalLink({ taskId }: { readonly taskId: string }) {
  const trpc = useTRPC();
  const host = useQuery(trpc.host.info.queryOptions());
  const href = buildVaultDeepLink(
    host.data?.vaultUrl,
    `/task/${encodeURIComponent(taskId)}`,
  );
  if (href === null) {
    return (
      <p className="iris-approval-hint" role="status">
        {host.isPending ? "Loading…" : "Open Iris in Safari to approve this."}
      </p>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="iris-btn iris-btn-sm iris-btn-primary"
    >
      <ExternalLink size={13} aria-hidden="true" />
      Approve in Safari
    </a>
  );
}
