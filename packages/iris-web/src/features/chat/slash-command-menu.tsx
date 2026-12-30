import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Home,
  Microscope,
  Minimize2,
  Sparkles,
  Wand2,
} from "lucide-react";
import { useMemo, useState, type KeyboardEvent } from "react";
import { RESEARCH_MODE_EVENT } from "#src/features/chat/interactive/research-mode-control.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

export type SlashCommandAction =
  | { readonly kind: "insert"; readonly text: string }
  | { readonly kind: "submit"; readonly text: string }
  | { readonly kind: "heartbeat" }
  | { readonly kind: "research" };

export type SlashCommandItem = {
  readonly id: string;
  readonly command: string;
  readonly title: string;
  readonly description: string;
  readonly group: "shortcuts" | "skills";
  readonly action: SlashCommandAction;
};

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    id: "builtin-research",
    command: "/research",
    title: "Research mode",
    description: "Toggle parallel multi-agent research mode",
    group: "shortcuts",
    action: { kind: "research" },
  },
  {
    id: "builtin-visualize",
    command: "/visualize",
    title: "Visualize",
    description: "Insert interactive HTML visualization prompt",
    group: "shortcuts",
    action: {
      kind: "insert",
      text: "Create a clean, interactive HTML visualization for: ",
    },
  },
  {
    id: "builtin-compact",
    command: "/compact",
    title: "Compact context",
    description: "Ask Iris to compact context.json",
    group: "shortcuts",
    action: {
      kind: "submit",
      text: "Please compact this session's context.json, summarizing earlier turns while preserving key decisions, facts, and open tasks.",
    },
  },
  {
    id: "builtin-heartbeat",
    command: "/heartbeat",
    title: "Heartbeat check",
    description: "Run proactive Iris heartbeat check",
    group: "shortcuts",
    action: { kind: "heartbeat" },
  },
  {
    id: "builtin-ha",
    command: "/ha",
    title: "Home Assistant",
    description: "Query or control Home Assistant devices",
    group: "shortcuts",
    action: {
      kind: "insert",
      text: "Check Home Assistant: ",
    },
  },
];

export function parseSlashQuery(text: string): string | null {
  if (!text.startsWith("/")) return null;
  if (text.includes("\n") || text.includes(" ")) return null;
  return text.slice(1).toLowerCase();
}

export function filterSlashCommands(
  query: string,
  extraItems: readonly SlashCommandItem[] = [],
): readonly SlashCommandItem[] {
  const all = [...BUILTIN_SLASH_COMMANDS, ...extraItems];
  if (query === "") return all;
  return all.filter(
    (item) =>
      item.command.slice(1).toLowerCase().includes(query) ||
      item.title.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query),
  );
}

function resolveSkillDisplayPath(skill: {
  readonly filename: string;
  readonly displayPath?: string;
}): string {
  return skill.displayPath !== undefined && skill.displayPath !== ""
    ? skill.displayPath
    : `~/.iris/skills/${skill.filename}`;
}

export function useSlashCommands(
  query: string | null,
): readonly SlashCommandItem[] {
  const trpc = useTRPC();
  const skillsQuery = useQuery({
    ...trpc.host.listSkills.queryOptions(),
    staleTime: 60_000,
    enabled: query !== null,
  });

  return useMemo(() => {
    if (query === null) return [];
    const skillItems: SlashCommandItem[] = (skillsQuery.data?.skills ?? []).map(
      (skill) => ({
        id: `skill-${skill.slug}`,
        command: `/${skill.slug}`,
        title: skill.name,
        description: skill.description,
        group: "skills",
        action: {
          kind: "insert",
          text: `Read ${resolveSkillDisplayPath(skill)} and help me with: `,
        },
      }),
    );

    return filterSlashCommands(query, skillItems);
  }, [query, skillsQuery.data]);
}

export function runSlashCommandAction(
  item: SlashCommandItem,
  handlers: {
    readonly isStreaming: boolean;
    readonly onUpdateDraft: (next: string) => void;
    readonly onFocusInput: () => void;
    readonly onSubmitPrompt: (text: string) => void;
    readonly onQueuePrompt: (text: string) => void;
  },
): void {
  switch (item.action.kind) {
    case "insert": {
      handlers.onUpdateDraft(item.action.text);
      handlers.onFocusInput();
      return;
    }
    case "submit": {
      handlers.onUpdateDraft("");
      if (handlers.isStreaming) handlers.onQueuePrompt(item.action.text);
      else handlers.onSubmitPrompt(item.action.text);
      return;
    }
    case "heartbeat": {
      handlers.onUpdateDraft("");
      globalThis.dispatchEvent(new CustomEvent("iris:run-heartbeat"));
      return;
    }
    case "research": {
      handlers.onUpdateDraft("");
      globalThis.dispatchEvent(
        new CustomEvent(RESEARCH_MODE_EVENT, {
          detail: { mode: "standard" },
        }),
      );
      handlers.onFocusInput();
    }
  }
}

export function useSlashComposerMenu(options: {
  readonly text: string;
  readonly isStreaming: boolean;
  readonly onUpdateDraft: (next: string) => void;
  readonly onFocusInput: () => void;
  readonly onSubmitPrompt: (text: string) => void;
  readonly onQueuePrompt: (text: string) => void;
}) {
  const { text } = options;
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const query = dismissedFor === text ? null : parseSlashQuery(text);
  const items = useSlashCommands(query);
  const open = query !== null && items.length > 0;
  const clampedIndex =
    items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);
  const activeItem = items[clampedIndex];

  const reset = () => {
    setActiveIndex(0);
    setDismissedFor(null);
  };

  const selectItem = (item: SlashCommandItem) => {
    reset();
    runSlashCommandAction(item, options);
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
    isImeConfirming: boolean,
  ): boolean => {
    if (!open) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + items.length) % items.length);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissedFor(text);
      return true;
    }
    const key = event.key;
    const isConfirm = key === "Tab" || (key === "Enter" && !event.shiftKey);
    if (isConfirm && activeItem !== undefined) {
      event.preventDefault();
      if (key !== "Enter" || !isImeConfirming) selectItem(activeItem);
      return true;
    }
    return false;
  };

  return {
    open,
    items,
    clampedIndex,
    activeItem,
    setActiveIndex,
    reset,
    selectItem,
    handleKeyDown,
  };
}

function SlashItemIcon({ item }: { readonly item: SlashCommandItem }) {
  if (item.group === "skills") return <Wand2 size={14} aria-hidden="true" />;
  switch (item.command) {
    case "/research":
      return <Microscope size={14} aria-hidden="true" />;
    case "/visualize":
      return <Sparkles size={14} aria-hidden="true" />;
    case "/compact":
      return <Minimize2 size={14} aria-hidden="true" />;
    case "/heartbeat":
      return <Activity size={14} aria-hidden="true" />;
    case "/ha":
      return <Home size={14} aria-hidden="true" />;
    default:
      return <Wand2 size={14} aria-hidden="true" />;
  }
}

export function SlashCommandMenu({
  menuId,
  items,
  activeIndex,
  onHoverIndex,
  onSelect,
}: {
  readonly menuId: string;
  readonly items: readonly SlashCommandItem[];
  readonly activeIndex: number;
  readonly onHoverIndex: (index: number) => void;
  readonly onSelect: (item: SlashCommandItem) => void;
}) {
  if (items.length === 0) return null;

  const firstSkillIdx = items.findIndex((item) => item.group === "skills");

  return (
    <div
      id={menuId}
      className="iris-slash-menu"
      role="listbox"
      aria-label="Slash commands and skills"
    >
      {items.map((item, index) => {
        const showSkillsHeader = index === firstSkillIdx;
        const showShortcutsHeader = index === 0 && item.group === "shortcuts";
        return (
          <div key={item.id}>
            {showShortcutsHeader ? (
              <div className="iris-slash-group-label" aria-hidden="true">
                Commands
              </div>
            ) : null}
            {showSkillsHeader ? (
              <>
                {index > 0 ? (
                  <hr aria-hidden="true" className="iris-menu-sep" />
                ) : null}
                <div className="iris-slash-group-label" aria-hidden="true">
                  Skills
                </div>
              </>
            ) : null}
            <button
              id={`${menuId}-${item.id}`}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              className="iris-slash-item"
              data-active={index === activeIndex ? "true" : "false"}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onMouseEnter={() => {
                onHoverIndex(index);
              }}
              onClick={() => {
                onSelect(item);
              }}
            >
              <span className="iris-slash-item-icon">
                <SlashItemIcon item={item} />
              </span>
              <span className="iris-slash-cmd">{item.command}</span>
              <span className="iris-slash-desc">{item.description}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
