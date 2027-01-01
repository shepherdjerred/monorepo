import { DEFAULT_TRACKER_URL } from "#domain/schemas.ts";
import {
  FIRST_PARTY_HOST_PATTERNS,
  OPTIONAL_HOST_PATTERNS,
} from "#domain/site-routing.ts";

export type ChromeManifestV3 = {
  readonly manifest_version: 3;
  readonly name: string;
  readonly short_name: string;
  readonly version: string;
  readonly description: string;
  readonly icons: Readonly<Record<"16" | "32" | "48" | "128", string>>;
  readonly action: {
    readonly default_title: string;
    readonly default_popup: string;
    readonly default_icon: Readonly<Record<"16" | "32" | "48", string>>;
  };
  readonly options_page: string;
  readonly background: {
    readonly service_worker: string;
    readonly type: "module";
  };
  readonly permissions: readonly string[];
  readonly host_permissions: readonly string[];
  readonly optional_host_permissions: readonly string[];
  readonly content_scripts: readonly {
    readonly matches: readonly string[];
    readonly js: readonly string[];
    readonly run_at: "document_start";
    readonly world: "MAIN" | "ISOLATED";
  }[];
  readonly commands: {
    readonly "open-feedback-area": {
      readonly suggested_key: {
        readonly default: string;
        readonly mac: string;
      };
      readonly description: string;
    };
  };
  readonly content_security_policy: {
    readonly extension_pages: string;
  };
};

export function buildManifest(version: string): ChromeManifestV3 {
  const trackerHostPattern = `${DEFAULT_TRACKER_URL}/*`;
  const passiveSites = FIRST_PARTY_HOST_PATTERNS.filter(
    (pattern) => pattern !== trackerHostPattern,
  );
  return {
    manifest_version: 3,
    name: "Browser Feedback for Tracker",
    short_name: "Feedback",
    version,
    description:
      "Capture annotated screenshots, element context, and redacted console/network traces directly into Tracker.",
    icons: {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "128": "icons/icon-128.png",
    },
    action: {
      default_title: "Browser Feedback",
      default_popup: "popup.html",
      default_icon: {
        "16": "icons/icon-16.png",
        "32": "icons/icon-32.png",
        "48": "icons/icon-48.png",
      },
    },
    options_page: "options.html",
    background: {
      service_worker: "background.js",
      type: "module",
    },
    permissions: [
      "contextMenus",
      "activeTab",
      "scripting",
      "storage",
      "webRequest",
    ],
    host_permissions: [...FIRST_PARTY_HOST_PATTERNS],
    optional_host_permissions: [...OPTIONAL_HOST_PATTERNS],
    content_scripts: [
      {
        matches: passiveSites,
        js: ["page-hook.js"],
        run_at: "document_start",
        world: "MAIN",
      },
      {
        matches: passiveSites,
        js: ["content-bootstrap.js"],
        run_at: "document_start",
        world: "ISOLATED",
      },
    ],
    commands: {
      "open-feedback-area": {
        suggested_key: {
          default: "Alt+Shift+F",
          mac: "Alt+Shift+F",
        },
        description: "Capture annotated area feedback",
      },
    },
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self';",
    },
  };
}
