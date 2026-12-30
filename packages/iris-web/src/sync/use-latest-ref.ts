import { useEffect, useRef, type RefObject } from "react";

export function useSyncRef<T>(ref: RefObject<T>, value: T): void {
  useEffect(() => {
    ref.current = value;
  });
}

export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useSyncRef(ref, value);
  return ref;
}
