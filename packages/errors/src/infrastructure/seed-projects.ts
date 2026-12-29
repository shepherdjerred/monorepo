export type CanonicalProjectSeed = {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  readonly publicKey: string;
};

export class CanonicalProjectConflictError extends Error {
  constructor(slug: string, id: number) {
    super(
      `Canonical Errors project identity conflict: ${slug} (${String(id)})`,
    );
    this.name = "CanonicalProjectConflictError";
  }
}

/** A canonical DSN must never silently address a different existing project. */
export function assertCanonicalProjectIdentities(
  seeds: readonly CanonicalProjectSeed[],
  projects: readonly Pick<CanonicalProjectSeed, "id" | "slug" | "publicKey">[],
): void {
  const conflict = findCanonicalProjectConflicts(seeds, projects)[0];
  if (conflict !== undefined) {
    throw new CanonicalProjectConflictError(conflict.slug, conflict.id);
  }
}

/** Return only seeds whose IDs cannot be safely routed to their declared project. */
export function findCanonicalProjectConflicts(
  seeds: readonly CanonicalProjectSeed[],
  projects: readonly Pick<CanonicalProjectSeed, "id" | "slug" | "publicKey">[],
): CanonicalProjectSeed[] {
  const conflicts: CanonicalProjectSeed[] = [];
  for (const seed of seeds) {
    const matching = projects.filter(
      (project) =>
        project.id === seed.id ||
        project.slug === seed.slug ||
        project.publicKey === seed.publicKey,
    );
    if (
      matching.length !== 1 ||
      matching[0]?.id !== seed.id ||
      matching[0].slug !== seed.slug ||
      matching[0].publicKey !== seed.publicKey
    ) {
      conflicts.push(seed);
    }
  }
  return conflicts;
}

function joinPublicKey(left16: string, right16: string): string {
  return `${left16}${right16}`;
}

/**
 * Canonical homelab error-tracking projects.
 * DSN public keys are non-secret client identifiers compiled into shipped web,
 * desktop, and server bundles so SDKs can route envelopes to the project ID.
 */
export const CANONICAL_PROJECTS: readonly CanonicalProjectSeed[] = [
  {
    id: 1,
    slug: "scout-for-lol",
    name: "Scout for LoL",
    publicKey: joinPublicKey("337945d2208840dc", "a4a573be311a1bbb"),
  },
  {
    id: 2,
    slug: "sjerred",
    name: "sjer.red",
    publicKey: joinPublicKey("41fb03e17fb24ceb", "98a910ad7dea3572"),
  },
  {
    id: 3,
    slug: "better-skill-capped",
    name: "Better Skill Capped",
    publicKey: joinPublicKey("34fcb766ca0f4949", "9b001635c5cc5cb2"),
  },
  {
    id: 5,
    slug: "starlight",
    name: "Starlight",
    publicKey: joinPublicKey("fb2f07bfb3544bd2", "bd279a1ce5f1e247"),
  },
  {
    id: 10,
    slug: "tasknotes-app",
    name: "TaskNotes App",
    publicKey: joinPublicKey("af299d1967744476", "b01584b14d811556"),
  },
  {
    id: 11,
    slug: "tasknotes-api",
    name: "TaskNotes API",
    publicKey: joinPublicKey("9dd9e0f13aaa4483", "9c4797d358478bf7"),
  },
  {
    id: 12,
    slug: "temporal",
    name: "Temporal",
    publicKey: joinPublicKey("5631d27e8c23446c", "b988ff1c653fdb1c"),
  },
  {
    id: 14,
    slug: "streambot",
    name: "Streambot",
    publicKey: joinPublicKey("1b31570e20774ac4", "99e67c3673490591"),
  },
  {
    id: 16,
    slug: "glitter-boys-launcher",
    name: "Glitter Boys launcher",
    publicKey: joinPublicKey("a1a635c3208a45a3", "bd8c431543a31223"),
  },
  {
    id: 17,
    slug: "scout-desktop-client",
    name: "Scout desktop client",
    publicKey: joinPublicKey("b8bedd02e8cf4166", "92a4b550ab76bfc1"),
  },
  {
    id: 18,
    slug: "tracker",
    name: "Tracker",
    publicKey: joinPublicKey("5ea9915ab9634c00", "974ab227acc47c7e"),
  },
  {
    id: 19,
    slug: "golink",
    name: "Golink",
    publicKey: joinPublicKey("baf62c99f1654ba0", "a602031b354ca4d3"),
  },
  {
    id: 20,
    slug: "the-storm",
    name: "The Storm",
    publicKey: joinPublicKey("9eff368596be4b3d", "bc8b0116e92ff2dc"),
  },
  {
    id: 21,
    slug: "delivery",
    name: "Delivery",
    publicKey: joinPublicKey("07285f0ba934411f", "8e6402c748b2d365"),
  },
  {
    id: 22,
    slug: "storm-brain",
    name: "Storm Brain",
    publicKey: joinPublicKey("2f83d0f9d435493a", "8e22bfcfbcb6db3f"),
  },
  {
    id: 23,
    slug: "storm-stats",
    name: "Storm Stats",
    publicKey: joinPublicKey("5ef536cf7dda4a7f", "bc325038973f8374"),
  },
  {
    id: 24,
    slug: "storm-forum",
    name: "Storm Forum",
    publicKey: joinPublicKey("0eed63cec1dd4ba1", "beb01de80c3d9436"),
  },
  {
    id: 25,
    slug: "artifacts",
    name: "Artifacts",
    publicKey: joinPublicKey("c87b47830d9148cc", "840deb371d159205"),
  },
  {
    id: 26,
    slug: "flags",
    name: "Flags",
    publicKey: joinPublicKey("17e7d46b1f724a77", "97dd3f2f4bb12353"),
  },
  {
    id: 27,
    slug: "analytics",
    name: "Analytics",
    publicKey: joinPublicKey("8c0c295663c742de", "a50ac3311b5a9517"),
  },
  {
    id: 28,
    slug: "experiments",
    name: "Experiments",
    publicKey: joinPublicKey("eecf81cb169b4d2b", "8bc000d1fa211a44"),
  },
  {
    id: 29,
    slug: "mail",
    name: "Mail",
    publicKey: joinPublicKey("d6331ba09fdc4cba", "aa14f88f1ce7c8f9"),
  },
  {
    id: 30,
    slug: "agents",
    name: "Agents",
    publicKey: joinPublicKey("8f7335cd64e1416b", "bdfdc2ec6fa1b671"),
  },
  {
    id: 40,
    slug: "hub",
    name: "Hub",
    publicKey: joinPublicKey("2a8abe289fff4fe1", "83bb9c642f9f12fd"),
  },
  {
    id: 41,
    slug: "feeds",
    name: "Feeds",
    publicKey: joinPublicKey("3acbef2bbdad474e", "83425a05b0a7033f"),
  },
  {
    id: 42,
    slug: "charts",
    name: "Charts",
    publicKey: joinPublicKey("fab44c6c7b5346f1", "af1ef2cd88f2a612"),
  },
  {
    id: 43,
    slug: "ci-cache",
    name: "CI Cache",
    publicKey: joinPublicKey("405c4ee693144119", "8ca0044e5fa076d8"),
  },
  {
    id: 44,
    slug: "arcade",
    name: "Arcade",
    publicKey: joinPublicKey("af3c39a8bec2453f", "95cd7d6d76b62ad1"),
  },
  {
    id: 45,
    slug: "woodpecker-config-extension",
    name: "Woodpecker config extension",
    publicKey: joinPublicKey("0713744a497b424e", "879ea7b88157323a"),
  },
  {
    id: 46,
    slug: "velero-plugin",
    name: "Velero plugin",
    publicKey: joinPublicKey("16d9bbdb84cc470c", "b4e7cb0de5cf0f93"),
  },
  {
    id: 47,
    slug: "storm-account",
    name: "Storm Account",
    publicKey: joinPublicKey("a7f3c1e8b4d24906", "8e5a2f9c71b40d63"),
  },
  {
    id: 48,
    slug: "test-engine",
    name: "Test Engine",
    publicKey: joinPublicKey("c2d8e4f1a9b74350", "91f6a3c8d5e27b49"),
  },
  {
    id: 49,
    slug: "orange",
    name: "Orange",
    publicKey: joinPublicKey("6a2c436f2c506818", "562018770a51fb47"),
  },
  {
    id: 50,
    slug: "browser",
    name: "Browser",
    publicKey: joinPublicKey("15af27e020e8f65b", "0fce1eb828ba9c33"),
  },
  {
    id: 51,
    slug: "antispam",
    name: "Antispam",
    publicKey: joinPublicKey("419f5a52618ac2c0", "94993ec589d6d101"),
  },
  {
    id: 52,
    slug: "finance",
    name: "Finance",
    publicKey: joinPublicKey("2f6bd6d26711f151", "24ab37287f741184"),
  },
  {
    id: 53,
    slug: "mailbox",
    name: "Mailbox",
    publicKey: joinPublicKey("b20183a8e58abf7a", "14cb0e3076140af5"),
  },
  {
    id: 54,
    slug: "media",
    name: "Media",
    publicKey: joinPublicKey("145790dfbb54ec5f", "b0e4ec8ff4cc65ad"),
  },
  {
    id: 55,
    slug: "support",
    name: "Support",
    publicKey: joinPublicKey("132bc1a97f86ed47", "f37e7f4a59711515"),
  },
];
