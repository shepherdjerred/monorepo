import { Dialog } from "@base-ui/react/dialog";
import { fmtExact, fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import {
  useWorkbench,
  type InspectorTarget,
} from "@shepherdjerred/finance/client/state/workbench.tsx";
import type {
  Account,
  Transaction,
} from "@shepherdjerred/finance/server/types.ts";
import { useNavigate } from "@tanstack/react-router";
import { Search } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

type CmdkItem = {
  readonly id: string;
  readonly label: string;
  readonly kind: string;
  readonly run: () => void;
};

type NavigateFn = ReturnType<typeof useNavigate>;

function buildCommandItems({
  accounts,
  transactions,
  navigate,
  toggleInspector,
  onApproveHighConf,
  inspect,
  query,
}: {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly navigate: NavigateFn;
  readonly toggleInspector: () => void;
  readonly onApproveHighConf: () => void;
  readonly inspect: (target: InspectorTarget) => void;
  readonly query: string;
}): readonly CmdkItem[] {
  const base: CmdkItem[] = [
    {
      id: "v-overview",
      label: "View: Overview (12-Month Ribbon)",
      kind: "View",
      run: () => {
        void navigate({ to: "/" });
      },
    },
    {
      id: "v-tx",
      label: "View: Transactions & Inbox",
      kind: "View",
      run: () => {
        void navigate({
          to: "/transactions",
          search: { tab: "ledger", filter: undefined },
        });
      },
    },
    {
      id: "v-rules",
      label: "View: Rules & hints.txt",
      kind: "View",
      run: () => {
        void navigate({
          to: "/transactions",
          search: { tab: "rules", filter: undefined },
        });
      },
    },
    {
      id: "v-cf",
      label: "View: Cash Flow & Sankey Diagram",
      kind: "View",
      run: () => {
        void navigate({ to: "/cashflow", search: { period: "dec" } });
      },
    },
    {
      id: "v-budgets",
      label: "View: Budgets (Flex & Rollover)",
      kind: "View",
      run: () => {
        void navigate({ to: "/budgets", search: { mode: "flex" } });
      },
    },
    {
      id: "v-recurring",
      label: "View: Recurring & Price Watch",
      kind: "View",
      run: () => {
        void navigate({ to: "/recurring" });
      },
    },
    {
      id: "v-sync",
      label: "View: Sync & Pipeline (29/29)",
      kind: "View",
      run: () => {
        void navigate({ to: "/sync" });
      },
    },
    {
      id: "a-insp",
      label: "Toggle Right Inspector (i)",
      kind: "Action",
      run: toggleInspector,
    },
    {
      id: "a-bulk",
      label: "Approve All High-Confidence Reviews",
      kind: "Action",
      run: onApproveHighConf,
    },
    ...transactions.slice(0, 6).map((t) => ({
      id: `tx-${t.id}`,
      label: `${t.merchant} (${fmtExact(t.amount)})`,
      kind: t.status === "review" ? "Review" : "Tx",
      run: () => {
        inspect({ type: "tx", id: t.id });
      },
    })),
    ...accounts.map((a) => ({
      id: `acct-${a.id}`,
      label: `${a.name} (${fmtUSD(a.balance)})`,
      kind: a.rescued ? `Rescued · ${a.tag}` : "Account",
      run: () => {
        inspect({ type: "account", id: a.id });
      },
    })),
  ];

  const s = query.trim().toLowerCase();
  if (s.length === 0) return base.slice(0, 12);
  return base
    .filter((it) => `${it.label} ${it.kind}`.toLowerCase().includes(s))
    .slice(0, 14);
}

export function CommandPalette({
  accounts,
  transactions,
  onApproveHighConf,
}: {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly onApproveHighConf: () => void;
}): ReactNode {
  const { cmdkOpen, setCmdkOpen, toggleInspector, inspect } = useWorkbench();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo(
    () =>
      buildCommandItems({
        accounts,
        transactions,
        navigate,
        toggleInspector,
        onApproveHighConf,
        inspect,
        query,
      }),
    [
      accounts,
      inspect,
      navigate,
      onApproveHighConf,
      query,
      toggleInspector,
      transactions,
    ],
  );

  const safeIdx = activeIdx >= items.length ? 0 : activeIdx;

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    switch (e.key) {
      case "ArrowDown": {
        e.preventDefault();
        if (items.length > 0) setActiveIdx((safeIdx + 1) % items.length);
        break;
      }
      case "ArrowUp": {
        e.preventDefault();
        if (items.length > 0) {
          setActiveIdx((safeIdx - 1 + items.length) % items.length);
        }
        break;
      }
      case "Enter": {
        e.preventDefault();
        const target = items[safeIdx];
        setCmdkOpen(false);
        setQuery("");
        if (target !== undefined) target.run();
        break;
      }
      default: {
        break;
      }
    }
  };

  return (
    <Dialog.Root
      open={cmdkOpen}
      onOpenChange={(open) => {
        setCmdkOpen(open);
        if (!open) {
          setQuery("");
          setActiveIdx(0);
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="cmdk-backdrop" />
        <Dialog.Popup
          className="cmdk-popup"
          aria-label="Command Palette"
          initialFocus={inputRef}
        >
          <Dialog.Title className="sr-only">Command Palette</Dialog.Title>
          <div className="cmdk-head">
            <Search
              size={15}
              aria-hidden="true"
              style={{ color: "var(--ink-muted)", flexShrink: 0 }}
            />
            <input
              ref={inputRef}
              type="text"
              className="cmdk-input"
              placeholder="Jump to view, account, transaction, budget, or month…"
              aria-label="Search views, accounts, transactions, or months"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIdx(0);
              }}
              onKeyDown={handleKeyDown}
            />
            <Dialog.Close className="btn btn-sm">Esc</Dialog.Close>
          </div>
          <div
            className="cmdk-list scroller"
            role="listbox"
            aria-label="Command palette results"
          >
            {items.length === 0 ? (
              <div
                style={{
                  padding: 18,
                  textAlign: "center",
                  color: "var(--ink-muted)",
                }}
              >
                No matching commands.
              </div>
            ) : (
              items.map((it, idx) => (
                <button
                  key={it.id}
                  type="button"
                  role="option"
                  aria-selected={idx === safeIdx}
                  className={`cmdk-item ${idx === safeIdx ? "is-active" : ""}`}
                  onClick={() => {
                    setCmdkOpen(false);
                    setQuery("");
                    it.run();
                  }}
                >
                  <span>{it.label}</span>
                  <span className="cmdk-kind">{it.kind}</span>
                </button>
              ))
            )}
          </div>
          <div className="cmdk-foot">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> move · <kbd>↵</kbd> select · <kbd>Esc</kbd> close
            </span>
            <span className="mono">Finance Workbench</span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
