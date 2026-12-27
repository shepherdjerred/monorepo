import type { ContainerProps } from "cdk8s-plus-31";
import { Cpu, SeccompProfileType } from "cdk8s-plus-31";
import { Size } from "cdk8s";
import {
  ROOT_GID,
  ROOT_UID,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import versions, {
  ADAPTIVE_LIGHTING_TARBALL_SHA256,
  AUDI_CONNECT_TARBALL_SHA256,
  CUSTOM_BRAND_ICONS_TARBALL_SHA256,
  DREO_TARBALL_SHA256,
  EMPORIA_VUE_TARBALL_SHA256,
  EUFY_TARBALL_SHA256,
  firstPartyImageRecipe,
  KUMO_TARBALL_SHA256,
  MYSA_TARBALL_SHA256,
  PETLIBRO_TARBALL_SHA256,
  SONOFF_TARBALL_SHA256,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/** How a component's release tarball maps onto the HA config PVC. */
export type HaComponentInstallSpec =
  | {
      /** Whole `custom_components/<slug>` subdir copied verbatim (HACS "integration" shape). */
      kind: "custom_components";
      /** Directory name under `custom_components/` — also the HA integration domain. */
      slug: string;
      /**
       * Checked-in `.patch` files under `patches/<slug>/`, applied via `patch -p1`
       * (in numbered-prefix order) against the extracted tarball at image-build time.
       */
      patches?: string[];
    }
  | {
      /** Specific pre-built files copied into `www/community/<slug>/` (HACS "plugin" shape). */
      kind: "www_community";
      slug: string;
      /**
       * Paths relative to the extracted tarball root, copied verbatim into the target dir.
       * Any `.js` file also gets a `.gz` sibling generated at image-build time.
       */
      files: string[];
    };

export type HaCustomComponentSpec = {
  /** `owner/repo` on GitHub — also the literal key into `versions.ts`. */
  repo: string;
  version: string;
  sha256: string;
  /** Name of the exported `_TARBALL_SHA256` constant, for human-readable test output. */
  sha256ConstName: string;
  install: HaComponentInstallSpec;
};

export const HA_CUSTOM_COMPONENTS: HaCustomComponentSpec[] = [
  {
    repo: "basnijholt/adaptive-lighting",
    version: versions["basnijholt/adaptive-lighting"],
    sha256: ADAPTIVE_LIGHTING_TARBALL_SHA256,
    sha256ConstName: "ADAPTIVE_LIGHTING_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "adaptive_lighting" },
  },
  {
    repo: "audiconnect/audi_connect_ha",
    version: versions["audiconnect/audi_connect_ha"],
    sha256: AUDI_CONNECT_TARBALL_SHA256,
    sha256ConstName: "AUDI_CONNECT_TARBALL_SHA256",
    install: {
      kind: "custom_components",
      slug: "audiconnect",
      patches: ["0001-pair-and-sign-remote-start.patch"],
    },
  },
  {
    repo: "JeffSteinbok/hass-dreo",
    version: versions["JeffSteinbok/hass-dreo"],
    sha256: DREO_TARBALL_SHA256,
    sha256ConstName: "DREO_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "dreo" },
  },
  {
    repo: "magico13/ha-emporia-vue",
    version: versions["magico13/ha-emporia-vue"],
    sha256: EMPORIA_VUE_TARBALL_SHA256,
    sha256ConstName: "EMPORIA_VUE_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "emporia_vue" },
  },
  {
    repo: "dlarrick/hass-kumo",
    version: versions["dlarrick/hass-kumo"],
    sha256: KUMO_TARBALL_SHA256,
    sha256ConstName: "KUMO_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "kumo" },
  },
  {
    // True upstream, not the retired shepherdjerred/Mysa_HA fork -- the 3
    // commits that used to live on that fork and the session recovery fix are
    // checked-in patches instead.
    repo: "kgelinas/Mysa_HA",
    version: versions["kgelinas/Mysa_HA"],
    sha256: MYSA_TARBALL_SHA256,
    sha256ConstName: "MYSA_TARBALL_SHA256",
    install: {
      kind: "custom_components",
      slug: "mysa",
      patches: [
        "0001-expose-device-setpoint-limits.patch",
        "0002-recover-uninitialized-session.patch",
      ],
    },
  },
  {
    repo: "jjjonesjr33/petlibro",
    version: versions["jjjonesjr33/petlibro"],
    sha256: PETLIBRO_TARBALL_SHA256,
    sha256ConstName: "PETLIBRO_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "petlibro" },
  },
  {
    repo: "AlexxIT/SonoffLAN",
    version: versions["AlexxIT/SonoffLAN"],
    sha256: SONOFF_TARBALL_SHA256,
    sha256ConstName: "SONOFF_TARBALL_SHA256",
    install: { kind: "custom_components", slug: "sonoff" },
  },
  {
    // Upstream directly (no fork) -- two source-level bug fixes (crash on
    // aiohttp keepalive timeout; persistent notification never
    // auto-dismissing on reconnect) are checked-in patches instead.
    repo: "fuatakgun/eufy_security",
    version: versions["fuatakgun/eufy_security"],
    sha256: EUFY_TARBALL_SHA256,
    sha256ConstName: "EUFY_TARBALL_SHA256",
    install: {
      kind: "custom_components",
      slug: "eufy_security",
      patches: [
        "0001-check-message-type-before-json.patch",
        "0002-dismiss-notification-on-reconnect.patch",
      ],
    },
  },
  {
    // Frontend plugin (HACS "plugin" category), not an integration: ships a
    // pre-built dist/ bundle, not custom_components/.
    repo: "elax46/custom-brand-icons",
    version: versions["elax46/custom-brand-icons"],
    sha256: CUSTOM_BRAND_ICONS_TARBALL_SHA256,
    sha256ConstName: "CUSTOM_BRAND_ICONS_TARBALL_SHA256",
    install: {
      kind: "www_community",
      slug: "custom-brand-icons",
      files: ["dist/custom-brand-icons.js"],
    },
  },
];

/**
 * Single offline init container that syncs all pre-baked Home Assistant custom
 * components and frontend plugins from the first-party `ha-custom-components`
 * image into `/config`, and prunes undeclared or retired HACS artifacts.
 */
export function createHaCustomComponentsInitContainer(): ContainerProps {
  return {
    name: "sync-ha-custom-components",
    image: firstPartyImageRecipe("ha-custom-components"),
    securityContext: {
      ensureNonRoot: false,
      user: ROOT_UID,
      group: ROOT_GID,
      readOnlyRootFilesystem: true,
      privileged: false,
      allowPrivilegeEscalation: false,
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
    resources: {
      cpu: { request: Cpu.millis(50), limit: Cpu.millis(200) },
      memory: { request: Size.mebibytes(32), limit: Size.mebibytes(128) },
    },
    volumeMounts: [],
  };
}
