import { useSyncExternalStore } from "react";
import { announceStatus } from "#src/sync/announcer.ts";

const STORAGE_KEY = "iris.streamerMode";

const DECOY_TITLES: readonly string[] = [
  "Foot Fetish Sites — Research",
  "How to Tell If My Cat Respects Me",
  "Best Sourdough Hydration Ratios",
  "Why Do Pigeons Never Have Babies",
  "Competitive Duck Herding Rules",
  "Tax-Deductible Goblin Investments",
  "Emergency Guacamole Ratios",
  "Am I Legally a Wizard in Washington",
  "Ranking Every Type of Cheese",
  "How to Befriend Local Crows",
  "Medieval Siege Engine HOA Loopholes",
  "Is 3AM Too Late for Tacos",
  "Top 10 Soup Tier List",
  "How Many Bananas Is Too Many",
  "DIY Submarine Safety Checklist",
  "Do Crabs Think Fish Are Flying",
  "Can I Train a Raccoon to Do Taxes",
  "Optimal Toast Crunchiness Curve",
  "Weirdly Specific Pasta Shapes",
  "Unlicensed Trebuchet Permits",
  "How to Win an Argument With a Goose",
  "Ranking Regional Gas Station Pizza",
  "Is Cereal Technically a Cold Soup",
  "Best Excuses to Leave a Zoom Call",
  "How to Adopt an Entire Pond of Frogs",
  "Secret Menu Items That Definitely Exist",
  "Converting My Garage Into a Ball Pit",
  "Are Birds Real — Follow-Up Notes",
  "Professional Nap Scheduling Strategy",
  "How Fast Is Too Fast for a Shopping Cart",
  "Best Rocks I Found This Week",
  "Should I Buy a Used Forklift",
  "Explaining Memes to a Victorian Child",
  "Troubleshooting Haunted Microwave",
  "Why Is My Dog Staring at the Wall",
  "Squirrel Deterrence Treaty Draft",
  "Rating Every Font Ever Made",
  "Can You Air-Fry Literally Anything",
  "Extreme Ironing World Championships",
  "How to Look Busy Holding a Clipboard",
  "Comparing 14 Identical Beige Paints",
  "Is a Hot Dog a Taco — Legal Brief",
  "Best Places to Hide a Giant Rubber Duck",
  "Speedrunning Grocery Shopping",
  "Why Do All USB Plugs Take 3 Tries",
  "Building a Tiny Hat for a Frog",
  "Definitive Ranking of Cloud Shapes",
  "How to Politely Decline a Pyramid Scheme",
];

const listeners = new Set<() => void>();
let initialized = false;
let currentEnabled = false;

function readStoredValue(): boolean {
  try {
    return globalThis.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  currentEnabled = readStoredValue();
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("storage", (event) => {
      if (
        event instanceof StorageEvent &&
        event.key !== STORAGE_KEY &&
        event.key !== null
      ) {
        return;
      }
      const next = readStoredValue();
      if (next !== currentEnabled) {
        currentEnabled = next;
        for (const listener of listeners) listener();
      }
    });
  }
}

function hashSessionId(sessionId: string): number {
  let hash = 0x81_1c_9d_c5;
  for (let i = 0; i < sessionId.length; i += 1) {
    hash ^= sessionId.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return hash >>> 0;
}

export function scrambleChatTitle(sessionId: string): string {
  const idx = hashSessionId(sessionId) % DECOY_TITLES.length;
  return DECOY_TITLES[idx] ?? "Totally Normal Chat";
}

export function getStreamerMode(): boolean {
  ensureInitialized();
  return currentEnabled;
}

export function setStreamerMode(enabled: boolean): void {
  ensureInitialized();
  if (currentEnabled === enabled) return;
  currentEnabled = enabled;
  try {
    if ("localStorage" in globalThis) {
      if (enabled) globalThis.localStorage.setItem(STORAGE_KEY, "true");
      else globalThis.localStorage.removeItem(STORAGE_KEY);
    }
  } catch (error: unknown) {
    console.warn("[iris] Could not persist streamer mode:", error);
  }
  for (const listener of listeners) listener();
  announceStatus(
    enabled
      ? "Streamer mode on — sidebar chat titles scrambled."
      : "Streamer mode off.",
  );
}

export function toggleStreamerMode(): boolean {
  const next = !getStreamerMode();
  setStreamerMode(next);
  return next;
}

function subscribe(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useStreamerMode(): boolean {
  return useSyncExternalStore(subscribe, getStreamerMode, () => false);
}
