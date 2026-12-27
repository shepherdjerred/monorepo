import type { ReactNode } from "react";
import { PageHeader } from "./components/page-header.tsx";
import { SpaLink } from "./components/spa-link.tsx";

export function NoticePage({
  title,
  linkLabel,
  primary = false,
  headingRef,
  children,
}: {
  readonly title: string;
  readonly linkLabel: string;
  readonly primary?: boolean;
  readonly headingRef?: (heading: HTMLHeadingElement | null) => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="stack-lg">
      <PageHeader>
        <h1 id="page-heading" tabIndex={-1} ref={headingRef}>
          {title}
        </h1>
      </PageHeader>
      <p className="block-message">{children}</p>
      <p className="form-actions">
        <SpaLink href="/" className={primary ? "btn btn-primary" : "btn"}>
          {linkLabel}
        </SpaLink>
      </p>
    </div>
  );
}
