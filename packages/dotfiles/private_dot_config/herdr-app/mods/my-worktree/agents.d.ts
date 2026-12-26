// Types for agents.js, for the dotfiles test suite's typecheck.

export type Mode = {
  id: string;
  label: string;
  args: string[];
  safe?: boolean;
};

export type Capabilities = {
  modes: Mode[];
  efforts: string[];
  model: ((model: string) => string[]) | null;
  effort: ((effort: string) => string[]) | null;
};

export type CatalogModel = { id: string; label: string; efforts?: string[] };
type LauncherOptions = { codexPlan?: boolean };

type Choice = {
  mode: string | null;
  model: string | null;
  effort: string | null;
};
export const DEFAULTS: Record<
  string,
  {
    model: string | null;
    effort: string | null;
    planEffort: string;
    planArgs?: string[];
  }
>;
export function defaultLabel(
  kind: "mode" | "model" | "effort",
  provider: string,
  choice: Choice,
): string | null;
export function togglePlan(choice: Choice): Choice;
export function hasOtherModes(caps: Capabilities): boolean;
export const AGENTS: Record<string, Capabilities>;
export function capabilities(
  provider: string,
  options?: LauncherOptions,
): Capabilities;
export function agentArgs(
  provider: string,
  choice: Choice,
  options?: LauncherOptions,
): { args: string[]; safe: boolean; env: Record<string, string> };
export function parseCodexModels(text: string): CatalogModel[];
export function parseAgyModels(text: string): CatalogModel[];
export function parseGrokModels(text: string): CatalogModel[];
export const CLAUDE_MODELS: CatalogModel[];
export const PROVIDER: Record<string, string>;
export const ICON: Record<string, string>;

type AgentUsage = {
  used: number | null;
  text: string;
  outdated: boolean;
  reason: string;
  remaining: number;
  score: number | null;
};
export function agentUsage(
  provider: string,
  cards: unknown,
  now: number,
): AgentUsage | null;
export function suggestAgent(
  choices: readonly { provider: string | null; available?: boolean }[],
  cards: unknown,
  now: number,
): { provider: string; reason: string } | null;
