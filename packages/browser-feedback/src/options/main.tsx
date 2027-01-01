import { createRoot } from "react-dom/client";
import { DEFAULT_SETTINGS } from "#domain/schemas.ts";
import { ExtensionStateSnapshotSchema } from "#shared/messages.ts";
import { OptionsApp } from "./options-app.tsx";
import "./options.css";

async function mountOptions(): Promise<void> {
  const rootEl = document.querySelector("#root");
  if (rootEl === null) return;
  let initialSettings = DEFAULT_SETTINGS;
  let initialOrigins: string[] = [];
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: "bf:get-state",
    });
    const perms = await chrome.permissions.getAll();
    const parsed = ExtensionStateSnapshotSchema.safeParse(response);
    if (parsed.success) {
      initialSettings = parsed.data.settings;
    }
    initialOrigins = perms.origins ?? [];
  } catch (error: unknown) {
    console.warn("[browser-feedback] options bootstrap fallback:", error);
  }
  createRoot(rootEl).render(
    <OptionsApp
      initialSettings={initialSettings}
      initialGrantedOrigins={initialOrigins}
    />,
  );
}

void mountOptions();
