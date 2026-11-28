import {
  BackLink,
  HeaderBar,
  State,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Route, Routes } from "react-router";

import { MessageDetailPage } from "./message-detail-page.tsx";
import { OutboxPage } from "./outbox-page.tsx";
import { routerLink } from "./router-link.tsx";
import { MailShell } from "./shell.tsx";
import { themeStore } from "./theme.ts";

function NotFoundPage(): React.JSX.Element {
  return (
    <main id="main">
      <title>Not Found | Mail</title>
      <HeaderBar
        lead={<BackLink href="/" label="Outbox" renderLink={routerLink} />}
        title="Page not found"
      />
      <State kind="empty">
        The requested Mail console route does not exist.
      </State>
    </main>
  );
}

export function App({
  theme = themeStore,
}: {
  readonly theme?: ThemeStore;
}): React.JSX.Element {
  return (
    <Routes>
      <Route element={<MailShell theme={theme} />}>
        <Route index element={<OutboxPage />} />
        <Route path="messages/:id" element={<MessageDetailPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
