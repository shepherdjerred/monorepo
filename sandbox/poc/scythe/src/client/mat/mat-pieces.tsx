import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  UpgradeDestination,
  UpgradeSource,
} from "#engine/rules/mat-upgrades.ts";

export type MatFace = "player" | "faction";
type MatPicker = {
  face: MatFace;
  eligible: readonly string[];
  selected?: string;
  placed?: string;
  pick: (key: string) => void;
};
type MatTools = {
  picker: MatPicker | null;
  setPicker: (picker: MatPicker | null) => void;
  face: MatFace;
  setFace: (face: MatFace) => void;
};
const Context = createContext<MatTools | null>(null);
export function MatPiecesProvider({ children }: { children: ReactNode }) {
  const [picker, setPicker] = useState<MatPicker | null>(null);
  const [face, setFace] = useState<MatFace>("player");
  return (
    <Context.Provider value={{ picker, setPicker, face, setFace }}>
      {children}
    </Context.Provider>
  );
}
export function useMatTools() {
  const tools = useContext(Context);
  if (!tools) throw new Error("Missing mat interaction provider");
  return tools;
}
export function useMatPiecePicker(picker: MatPicker | null) {
  const { setPicker, setFace } = useMatTools();
  const latest = useRef(picker);
  latest.current = picker;
  const key =
    picker === null
      ? null
      : JSON.stringify([
          picker.eligible,
          picker.selected,
          picker.placed,
          picker.face,
        ]);
  useLayoutEffect(() => {
    const current = latest.current;
    if (!current) return;
    setPicker({ ...current, pick: (choice) => latest.current?.pick(choice) });
    return () => {
      setPicker(null);
    };
  }, [key, setPicker]);
  const face = picker?.face;
  useLayoutEffect(() => {
    if (face) setFace(face);
  }, [face, setFace]);
}
export function cubeKey(source: UpgradeSource) {
  return "cube-" + source.sourceSocket;
}
export function costKey(destination: UpgradeDestination) {
  return (
    "cost-" +
    String(destination.bottomSectionIndex) +
    "-" +
    String(destination.destinationSocket)
  );
}
