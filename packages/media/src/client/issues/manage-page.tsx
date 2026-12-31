import { PageTitle } from "#client/components.tsx";

export function ManageIssuesPage() {
  return (
    <PageTitle title="Issues triage">
      <p>Review reports, replies, and report-time diagnostics.</p>
      <a
        className="button primary"
        href="https://support.tailnet-1a49.ts.net/?product=media"
      >
        Open Media Support queue
      </a>
    </PageTitle>
  );
}
