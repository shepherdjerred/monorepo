import { useState } from "react";
import { z } from "zod";
import {
  DEFAULT_SETTINGS,
  ExtensionSettingsSchema,
  type ExtensionSettings,
} from "#domain/schemas.ts";
import {
  CustomRoutesSection,
  PassiveOriginsSection,
  TrackerDefaultsForm,
  type StatusBanner,
} from "./options-sections.tsx";

const SaveSettingsResponseSchema = z.object({
  ok: z.boolean(),
  trackerReachable: z.boolean().optional(),
});

const TestConnectionResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    projectCount: z.number(),
    labelCount: z.number(),
  }),
  z.object({
    ok: z.literal(false),
    error: z.string(),
  }),
]);

async function registerOriginCaptureScripts(
  originPattern: string,
): Promise<void> {
  try {
    await chrome.scripting.registerContentScripts([
      {
        id: `bf-hook-${originPattern}`,
        matches: [originPattern],
        js: ["page-hook.js"],
        runAt: "document_start",
        world: "MAIN",
      },
      {
        id: `bf-boot-${originPattern}`,
        matches: [originPattern],
        js: ["content-bootstrap.js"],
        runAt: "document_start",
        world: "ISOLATED",
      },
    ]);
  } catch (error: unknown) {
    console.warn(
      "[browser-feedback] content script registration skipped:",
      error,
    );
  }
}

export function OptionsApp({
  initialSettings = DEFAULT_SETTINGS,
  initialGrantedOrigins = [],
}: {
  readonly initialSettings?: ExtensionSettings;
  readonly initialGrantedOrigins?: readonly string[];
}): React.JSX.Element {
  const [settings, setSettings] = useState<ExtensionSettings>(initialSettings);
  const [newPattern, setNewPattern] = useState("");
  const [newProject, setNewProject] = useState("");
  const [extraOrigin, setExtraOrigin] = useState("");
  const [grantedOrigins, setGrantedOrigins] = useState<string[]>([
    ...initialGrantedOrigins,
  ]);
  const [status, setStatus] = useState<StatusBanner | null>(null);

  const handleSave = async () => {
    const parsed = ExtensionSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      setStatus({
        tone: "err",
        text: parsed.error.issues[0]?.message ?? "Invalid settings values.",
      });
      return;
    }
    const raw: unknown = await chrome.runtime.sendMessage({
      type: "bf:save-settings",
      settings: parsed.data,
    });
    const result = SaveSettingsResponseSchema.safeParse(raw);
    setStatus({
      tone: result.success && result.data.ok ? "ok" : "err",
      text:
        result.success && result.data.trackerReachable === true
          ? "Saved settings and refreshed Tracker catalog."
          : "Saved settings (Tracker currently unreachable; offline mode active).",
    });
  };

  const handleTest = async () => {
    setStatus(null);
    const raw: unknown = await chrome.runtime.sendMessage({
      type: "bf:test-connection",
      trackerUrl: settings.trackerUrl,
    });
    const parsed = TestConnectionResponseSchema.safeParse(raw);
    if (parsed.success && parsed.data.ok) {
      setStatus({
        tone: "ok",
        text: `Connected to Tracker (${String(parsed.data.projectCount)} projects, ${String(parsed.data.labelCount)} labels).`,
      });
    } else {
      setStatus({
        tone: "err",
        text:
          parsed.success && !parsed.data.ok
            ? parsed.data.error
            : "Could not reach Tracker.",
      });
    }
  };

  const handleAddRoute = () => {
    const pattern = newPattern.trim().toLowerCase();
    const projectSlug = newProject.trim().toLowerCase();
    if (pattern.length === 0 || projectSlug.length === 0) return;
    setSettings({
      ...settings,
      customRoutes: [
        ...settings.customRoutes.filter((rule) => rule.pattern !== pattern),
        { pattern, projectSlug },
      ],
    });
    setNewPattern("");
    setNewProject("");
  };

  const handleGrantOrigin = async () => {
    const raw = extraOrigin.trim();
    if (raw.length === 0) return;
    let originPattern: string;
    try {
      const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
      originPattern = `${parsed.origin}/*`;
    } catch {
      setStatus({ tone: "err", text: "Enter a valid hostname or URL." });
      return;
    }
    const granted = await chrome.permissions.request({
      origins: [originPattern],
    });
    if (!granted) {
      setStatus({ tone: "err", text: "Host permission request was declined." });
      return;
    }
    await registerOriginCaptureScripts(originPattern);
    const perms = await chrome.permissions.getAll();
    setGrantedOrigins(perms.origins ?? []);
    setExtraOrigin("");
    setStatus({
      tone: "ok",
      text: `Enabled passive capture for ${originPattern}.`,
    });
  };

  return (
    <main className="options-shell">
      <header className="options-header">
        <h1>Browser Feedback Settings</h1>
        <p>
          Configure Tracker connection, actor identity, custom hostname routing,
          and optional passive capture origins.
        </p>
      </header>
      <TrackerDefaultsForm
        settings={settings}
        status={status}
        onChange={setSettings}
        onSave={() => {
          void handleSave();
        }}
        onTest={() => {
          void handleTest();
        }}
        onReset={() => {
          setSettings(DEFAULT_SETTINGS);
        }}
      />
      <CustomRoutesSection
        routes={settings.customRoutes}
        newPattern={newPattern}
        newProject={newProject}
        onPatternChange={setNewPattern}
        onProjectChange={setNewProject}
        onAdd={handleAddRoute}
        onRemove={(pattern) => {
          setSettings({
            ...settings,
            customRoutes: settings.customRoutes.filter(
              (rule) => rule.pattern !== pattern,
            ),
          });
        }}
      />
      <PassiveOriginsSection
        grantedOrigins={grantedOrigins}
        extraOrigin={extraOrigin}
        onExtraOriginChange={setExtraOrigin}
        onGrantOrigin={() => {
          void handleGrantOrigin();
        }}
      />
    </main>
  );
}
