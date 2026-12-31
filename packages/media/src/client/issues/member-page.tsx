import type { MediaUser } from "#shared/contract.ts";
import { PageTitle } from "#client/components.tsx";
import { EmptyNote, Panel } from "#client/ui/panel.tsx";
import { SupportHistory } from "./support-history.tsx";

export function MemberIssuesPage({ user }: { user: MediaUser }) {
  return (
    <>
      <PageTitle title="My reported issues">
        <p>
          Track playback, subtitle, quality, and download issues you have
          reported on titles in your library.
        </p>
      </PageTitle>
      {user.issueWriter === "support" ? (
        <SupportHistory actorId={user.id} />
      ) : (
        <Panel title="Support reports">
          <EmptyNote>Support reports are unavailable.</EmptyNote>
        </Panel>
      )}
    </>
  );
}
