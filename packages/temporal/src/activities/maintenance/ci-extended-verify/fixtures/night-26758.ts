// Recorded red night: Woodpecker pipeline 26758 (2026-12-16) as the evidence
// activity reads it. Failed tasks come from the turbo summaries of its two
// main step logs; commit ranges come from main's history (linear, so both
// ranges share the newest 40 commits below their common head).
import type { ExtendedVerifyEvidence } from "#shared/ci-extended-verify.ts";

const SOURCE = "f7eaa46b7eb16765328af75b0e8a8be0aa246db2";
const NEWEST_40 = [
  {
    sha: "f7eaa46b7eb16765328af75b0e8a8be0aa246db2",
    subject:
      "fix(homelab): remediate cluster health alerts, backup lag, NVMe writes, and B2 retention (#6348)",
  },
  {
    sha: "06483268dcef8fd277f23791a5352fe567ae07e1",
    subject:
      "fix(toolkit): harden Windows install, passthrough, cache, tend, credentials, and SQLite cleanup (#6327)",
  },
  {
    sha: "f5af7d7161066db20241bd24f1b51c2abcdb5c6e",
    subject:
      "feat(dotfiles): record jobs Hermes host and add Hermes Light installer (#6349)",
  },
  {
    sha: "5a90ba6466db247cb729d86184bc15fcd20a8f6e",
    subject:
      "fix(the-storm): preserve /reset access for allowlisted accounts (#6297)",
  },
  {
    sha: "ecbfcf32e465d94dd4dd29d4dbaa67b5a376599d",
    subject:
      "feat(scout-for-lol): give deeper crawl players and independent routes a turn (#6315)",
  },
  {
    sha: "17c1e6fc9d94b34cb129ce67cd35fa30190a4c7a",
    subject:
      "feat(scout-for-lol): explain crawl throughput and rate budget stops (#6311)",
  },
  {
    sha: "d5199c17ee1ece77df5ba3b7b2b7d9a76660c07d",
    subject:
      "chore(ops-model): restore automatic promotion for minecraft/tsmc (#6288)",
  },
  {
    sha: "41681dda52016287b68ded6046b8fc041a19b3c4",
    subject:
      "fix(woodpecker-config-extension): force semgrep main ref update past stale golden (#6344)",
  },
  {
    sha: "01f52d23b559c46409a84aaf6a1e98533492c596",
    subject:
      "fix(dotfiles-windows): resolve Muse native binary in Windows fish (#6342)",
  },
  {
    sha: "188b03d703629f872f0805b3d27c5a9697979a0e",
    subject:
      "perf(ci): install each image from a lockfile projected onto its closure (#5393)",
  },
  {
    sha: "4301d0907add243b2d71befc0cfb225f7efc8d33",
    subject: "fix(dotfiles-windows): restore Muse startup (#6335)",
  },
  {
    sha: "16d3cdebf4fa1b788fbf54238b9ac4843f78d87f",
    subject:
      "fix(scout-for-lol): fix Windows dev-lake path guards and NSIS autostart migration (#6326)",
  },
  {
    sha: "2a176b995b75a40df81ab0532bd15f09ef33ed9b",
    subject:
      "fix(media): support native Windows tooling and streambot tests (#6328)",
  },
  {
    sha: "416cc95f7471adb6dd46cecdf34352b0baabf472",
    subject:
      "fix(dotfiles-windows,dotfiles): fix Windows AWS profile, skill sync, updater, gcx, theme hook, and lint parity (#6330)",
  },
  {
    sha: "7c2ef6c7949e8d3738074a612d1a00b9800efcf3",
    subject:
      "fix(the-storm): clarify camp chartering and /perks UX, bump Geyser to b1338 (#6322)",
  },
  {
    sha: "bc3ca070dbb1003a3012326d426a39d7dbdbcb9b",
    subject:
      "fix(agents): wire Delivery sync, harden Brim archive pull, batch Fleet counts, and fix backfill (#5918)",
  },
  {
    sha: "77f84aa82612dae276f324443f47c67113093a66",
    subject:
      "fix(ci): separate Test Engine and Storm Stats image smoke ports (#6331)",
  },
  {
    sha: "826ccc8b4b29de7f59e0db75b87417ab54afd4fa",
    subject:
      "chore(deps): update six JavaScript libraries and migrate unfinished media hashes (#6253)",
  },
  {
    sha: "77828543072ccd537e960eda4411bd5be8331ac8",
    subject:
      "fix(tasknotes-windows): fix WinUI 3 startup crash and TaskEditorView recurrence crash (#6324)",
  },
  {
    sha: "f468877ae5d8b68a5691c93f2970d07b75959b23",
    subject:
      "fix(deps): require 30 days of release history before software updates (#6252)",
  },
  {
    sha: "a73bd66a9e6d4220f10acfdfa7a01081281b36b7",
    subject:
      "fix(tasknotes-windows): fix WinUI 3 Release and E2E compile errors (#6314)",
  },
  {
    sha: "5b14222ba24f38ea9086433ddfb08ea3b15c13b3",
    subject:
      "fix(the-storm): search 3D-nearest safe spots and keep Nether teleports below the roof (#6262)",
  },
  {
    sha: "e9b40ee78d4bd64bfb63badaad3189c9c17634da",
    subject:
      "fix(temporal): pack large Renovate facets for Hub snapshots (#6302)",
  },
  {
    sha: "8853be17aafe83b22cbdf37328f93759b4c9095d",
    subject:
      "fix(scout-for-lol): make the design audit deterministic and green (#6239)",
  },
  {
    sha: "b38da3b89cb8218de5ab1b856d328e16a83ee288",
    subject:
      "fix(homelab): run cloudflare-operator v0.14.0 with its controller image pinned (#5590)",
  },
  {
    sha: "e0dd24fb87623a4555fe4603d359d4fe87982323",
    subject:
      "docs(dotfiles): sync local changes across devices eagerly (#6306)",
  },
  {
    sha: "a6b06221c4aacc5db24608279d65b9cc26725a2b",
    subject:
      'fix(tasks-for-obsidian): remove "Apple" from Watch AppIntent description (ITMS-90626) (#6307)',
  },
  {
    sha: "ca37f2eb6e823ef3f75777d121c042069105dfbf",
    subject:
      "fix(homelab): register trust-manager under a distinct Application (#6304)",
  },
  {
    sha: "c2293d7bffce6b612c89cba72711b3e8fb975397",
    subject:
      "test(alert-dashboard): freeze Temporal.Now.plainDateISO in flags product-page test (#6305)",
  },
  {
    sha: "263b6940975e884c62acae7c26a53d954b2f97b2",
    subject:
      "fix(toolkit): recover Windows Herdr conversations through PowerShell (#6259)",
  },
  {
    sha: "983165c108e1ce5a9bdc33cc61e1e386564b90cd",
    subject:
      "fix(test-engine): raise Bun idleTimeout, unbatch client tRPC, and optimize live SQL queries (#6303)",
  },
  {
    sha: "93f5c178200bc131fa3797d0925ff75b08855e5f",
    subject: "feat(homelab): restore the trust-manager installation (#6281)",
  },
  {
    sha: "54c55425a60cc12c81dddf184fb49d78d103b5d9",
    subject:
      "fix(temporal): let Delivery prune retired enforcement-staging policies on any release (#5612)",
  },
  {
    sha: "b59c183f0b3997528b3406b5fc9063ced3bdcc40",
    subject:
      "fix(temporal): clamp LLM delta synthesis bounds and ground Discourse topic URLs (#6301)",
  },
  {
    sha: "5de9eeed010842e1c2fee5fc35422518b1ff4a5f",
    subject: "fix(media): handle Plex library refusals during sign-in (#6298)",
  },
  {
    sha: "c64ac355451947fbb3a144549e1b06b0ae2f5a9a",
    subject:
      "fix(test-engine): aggregate Prisma reads in SQL and chunk ingest to fix 512 MiB OOM (#6299)",
  },
  {
    sha: "e49e286cfebb18dcc4649e741ad38d4885f0d22d",
    subject:
      "feat(root): scope provider credentials and track paid API spend (#6270)",
  },
  {
    sha: "9e167d36c80918e735471d4f4f2afcfc67f9f49c",
    subject:
      "feat(test-engine): implement combined readiness-matrix and workspace-health UI and docs (#6277)",
  },
  {
    sha: "44017a386db6dc0d03875f9432541f5825b6b03c",
    subject:
      "fix(temporal): close final 10 live Renovate release-notes gaps (100% coverage) (#6296)",
  },
  {
    sha: "f390d87d337e90e04df5195acd223230d9312a8d",
    subject:
      "feat(homelab): read flag snapshots over tRPC in every flagsEnv workload (#5985)",
  },
];

export const NIGHT_26758: ExtendedVerifyEvidence = {
  night: {
    pipeline: 26_758,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/26758",
    source: SOURCE,
    night: "2026-12-16",
    status: "failure",
  },
  findings: [
    {
      name: "verify-extended",
      state: "failure",
      failedTasks: [
        "@scout-for-lol/backend#test:extended:db",
        "@shepherdjerred/media#test:extended",
        "@shepherdjerred/temporal#test:extended",
      ],
      totalTasks: 111,
      finished: true,
      detail: "3 of 111 tasks failed",
    },
    {
      name: "verify-coverage-nightly",
      state: "failure",
      failedTasks: [
        "@scout-for-lol/backend#test:ci:db",
        "@scout-for-lol/backend#test:ci:free-1",
        "@scout-for-lol/backend#test:ci:free-2",
        "@shepherdjerred/media#test:ci",
        "scout-for-lol#test:ci",
      ],
      totalTasks: 212,
      finished: true,
      detail: "5 of 212 tasks failed",
    },
  ],
  lastGreen: {
    pipeline: 23_344,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/23344",
    source: "0099774e8684a1d071e345e5d54b66501703129d",
    night: "2026-12-07",
    status: "success",
  },
  previousNight: {
    pipeline: 26_134,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/26134",
    source: "49bf1120e8366cd2e38f0ac1e44d83b848e8d5a8",
    night: "2026-12-15",
    status: "failure",
  },
  sinceLastGreen: {
    base: "0099774e8684a1d071e345e5d54b66501703129d",
    head: SOURCE,
    total: 444,
    commits: NEWEST_40,
    compareUrl:
      "https://github.com/shepherdjerred/monorepo/compare/0099774e8684a1d071e345e5d54b66501703129d...f7eaa46b7eb16765328af75b0e8a8be0aa246db2",
  },
  sincePreviousNight: {
    base: "49bf1120e8366cd2e38f0ac1e44d83b848e8d5a8",
    head: SOURCE,
    total: 80,
    commits: NEWEST_40,
    compareUrl:
      "https://github.com/shepherdjerred/monorepo/compare/49bf1120e8366cd2e38f0ac1e44d83b848e8d5a8...f7eaa46b7eb16765328af75b0e8a8be0aa246db2",
  },
};
