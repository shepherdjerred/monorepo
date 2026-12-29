import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type InspectorTarget =
  | { readonly type: "tx"; readonly id: string }
  | { readonly type: "month"; readonly id: string }
  | { readonly type: "account"; readonly id: string }
  | { readonly type: "budget"; readonly id: string }
  | { readonly type: "recurring"; readonly id: string }
  | { readonly type: "connector"; readonly id: string }
  | { readonly type: "imap"; readonly id: string };

export type ToastState = {
  readonly message: string;
  readonly canUndo: boolean;
} | null;

type WorkbenchContextValue = {
  readonly inspectorOpen: boolean;
  readonly setInspectorOpen: (open: boolean) => void;
  readonly toggleInspector: () => void;
  readonly inspector: InspectorTarget;
  readonly inspect: (target: InspectorTarget) => void;
  readonly selectedMonthId: string;
  readonly setSelectedMonthId: (id: string) => void;
  readonly accountFilter: string | null;
  readonly setAccountFilter: (id: string | null) => void;
  readonly cmdkOpen: boolean;
  readonly setCmdkOpen: (open: boolean) => void;
  readonly toast: ToastState;
  readonly showToast: (message: string, canUndo?: boolean) => void;
  readonly dismissToast: () => void;
};

const WorkbenchContext = createContext<WorkbenchContextValue | null>(null);

export function WorkbenchProvider({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspector, setInspector] = useState<InspectorTarget>({
    type: "tx",
    id: "TX-8841",
  });
  const [selectedMonthId, setSelectedMonthId] = useState("2026-12");
  const [accountFilter, setAccountFilter] = useState<string | null>(null);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toggleInspector = useCallback(() => {
    setInspectorOpen((prev) => !prev);
  }, []);

  const inspect = useCallback((target: InspectorTarget) => {
    setInspector(target);
    setInspectorOpen(true);
  }, []);

  const dismissToast = useCallback(() => {
    setToast(null);
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const showToast = useCallback((message: string, canUndo = true) => {
    setToast({ message, canUndo });
    if (toastTimerRef.current !== null) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4200);
  }, []);

  const value = useMemo<WorkbenchContextValue>(
    () => ({
      inspectorOpen,
      setInspectorOpen,
      toggleInspector,
      inspector,
      inspect,
      selectedMonthId,
      setSelectedMonthId,
      accountFilter,
      setAccountFilter,
      cmdkOpen,
      setCmdkOpen,
      toast,
      showToast,
      dismissToast,
    }),
    [
      inspectorOpen,
      toggleInspector,
      inspector,
      inspect,
      selectedMonthId,
      accountFilter,
      cmdkOpen,
      toast,
      showToast,
      dismissToast,
    ],
  );

  return <WorkbenchContext value={value}>{children}</WorkbenchContext>;
}

export function useWorkbench(): WorkbenchContextValue {
  const ctx = useContext(WorkbenchContext);
  if (ctx === null) {
    throw new Error("useWorkbench must be used inside WorkbenchProvider");
  }
  return ctx;
}
