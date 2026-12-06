import { createContext, useContext, type ReactNode } from "react";
import {
  createThemeStore,
  type ResolvedTheme,
  type ThemeStore,
} from "@shepherdjerred/console-ui";

const defaultThemeStore = createThemeStore();
const ThemeContext = createContext<ThemeStore>(defaultThemeStore);

export function AnalyticsThemeProvider({
  store,
  children,
}: {
  readonly store: ThemeStore;
  readonly children: ReactNode;
}): React.JSX.Element {
  return <ThemeContext value={store}>{children}</ThemeContext>;
}

export function useThemeStore(): ThemeStore {
  return useContext(ThemeContext);
}

export function useResolvedTheme(): ResolvedTheme {
  const store = useContext(ThemeContext);
  return store.useResolvedTheme();
}
