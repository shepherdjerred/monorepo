import { Contrast } from "lucide-react";
import { useSyncExternalStore } from "react";
import { currentTheme, onThemeChange, switchTheme } from "./theme.ts";

export function ThemeButton() {
  const theme = useSyncExternalStore(onThemeChange, currentTheme);
  return (
    <button
      type="button"
      className="icon-button"
      onClick={switchTheme}
      aria-label={
        theme === "dark" ? "Switch to light colors" : "Switch to dark colors"
      }
    >
      <Contrast size={20} aria-hidden />
    </button>
  );
}
