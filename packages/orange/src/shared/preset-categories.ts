import type { CATEGORY_TAG_COLORS, CATEGORY_THRESHOLDS } from "./choices.ts";

type Threshold = (typeof CATEGORY_THRESHOLDS)[number];

export const THRESHOLD_MIN_PROBABILITY: Readonly<Record<Threshold, number>> = {
  STRICT: 0.8,
  BALANCED: 0.5,
  BROAD: 0.3,
};

export type PresetCategoryDefinition = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly promptText: string;
  readonly defaultColor: (typeof CATEGORY_TAG_COLORS)[number];
  readonly position: number;
};

export const PRESET_CATEGORIES: readonly PresetCategoryDefinition[] = [
  {
    id: "preset:ai-llms",
    slug: "ai-llms",
    name: "AI & LLMs",
    shortLabel: "AI",
    promptText:
      "This Hacker News submission is primarily about artificial intelligence, large language models, generative AI, machine learning models, AI coding agents, or AI labs and products.",
    defaultColor: "AMBER",
    position: 0,
  },
  {
    id: "preset:politics-policy",
    slug: "politics-policy",
    name: "Politics & Policy",
    shortLabel: "Politics",
    promptText:
      "This Hacker News submission is primarily about government policy, elections, politicians, geopolitics, regulation, legislation, or partisan political commentary.",
    defaultColor: "RED",
    position: 1,
  },
  {
    id: "preset:crypto-web3",
    slug: "crypto-web3",
    name: "Crypto & Web3",
    shortLabel: "Crypto",
    promptText:
      "This Hacker News submission is primarily about cryptocurrency, Bitcoin, Ethereum, blockchains, NFTs, DeFi, or Web3 protocols and exchanges.",
    defaultColor: "AMBER",
    position: 2,
  },
  {
    id: "preset:startups-vc",
    slug: "startups-vc",
    name: "Startups & VC",
    shortLabel: "Startups",
    promptText:
      "This Hacker News submission is primarily about startup fundraising, venture capital, Y Combinator, founder essays, acquisitions, or startup business strategy.",
    defaultColor: "BLUE",
    position: 3,
  },
  {
    id: "preset:security-privacy",
    slug: "security-privacy",
    name: "Security & Privacy",
    shortLabel: "Security",
    promptText:
      "This Hacker News submission is primarily about cybersecurity, vulnerabilities, CVEs, cryptography, reverse engineering, surveillance, or digital privacy.",
    defaultColor: "RED",
    position: 4,
  },
  {
    id: "preset:systems-low-level",
    slug: "systems-low-level",
    name: "Systems & Low-Level",
    shortLabel: "Systems",
    promptText:
      "This Hacker News submission is primarily about operating systems, kernels, databases, distributed systems, compilers, networking, Rust, C, C++, or hardware performance engineering.",
    defaultColor: "GREEN",
    position: 5,
  },
  {
    id: "preset:programming-devtools",
    slug: "programming-devtools",
    name: "Programming & DevTools",
    shortLabel: "DevTools",
    promptText:
      "This Hacker News submission is primarily about software engineering, programming languages, CLI tools, editors, testing, version control, or developer tooling.",
    defaultColor: "BLUE",
    position: 6,
  },
  {
    id: "preset:web-frontend",
    slug: "web-frontend",
    name: "Web & Frontend",
    shortLabel: "Web",
    promptText:
      "This Hacker News submission is primarily about web browsers, HTML, CSS, JavaScript, TypeScript, frontend frameworks, WebAssembly, or web design and accessibility.",
    defaultColor: "BLUE",
    position: 7,
  },
  {
    id: "preset:science-hardware",
    slug: "science-hardware",
    name: "Science & Hardware",
    shortLabel: "Science",
    promptText:
      "This Hacker News submission is primarily about scientific research, physics, biology, medicine, spaceflight, electronics, semiconductors, or physical engineering.",
    defaultColor: "GREEN",
    position: 8,
  },
  {
    id: "preset:careers-workplace",
    slug: "careers-workplace",
    name: "Careers & Workplace",
    shortLabel: "Careers",
    promptText:
      "This Hacker News submission is primarily about tech careers, hiring, interviews, layoffs, compensation, remote work, engineering management, or workplace culture.",
    defaultColor: "GRAY",
    position: 9,
  },
  {
    id: "preset:show-hn-launches",
    slug: "show-hn-launches",
    name: "Show HN & Launches",
    shortLabel: "Show HN",
    promptText:
      "This Hacker News submission is a Show HN project, open-source release announcement, indie maker launch, or personal software/hardware build demonstration.",
    defaultColor: "GREEN",
    position: 10,
  },
  {
    id: "preset:culture-media",
    slug: "culture-media",
    name: "Culture & Media",
    shortLabel: "Culture",
    promptText:
      "This Hacker News submission is primarily about arts, history, books, journalism, gaming, design history, society, or general human-interest essays outside software engineering.",
    defaultColor: "GRAY",
    position: 11,
  },
];

export function matchesCategoryThreshold(
  probability: number,
  threshold: Threshold,
): boolean {
  return probability >= THRESHOLD_MIN_PROBABILITY[threshold];
}
