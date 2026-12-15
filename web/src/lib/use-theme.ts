import { useState } from "react";

export type Theme = "light" | "dark";

// The entry script restores the preference before React mounts. Login and
// the signed-in shell mount in turn, so both start from the visible theme.
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === "light" ? "light" : "dark"
  );

  function selectTheme(next: Theme) {
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try {
      localStorage.setItem("sorack-theme", next);
    } catch {
      // The current document can still switch themes when storage is blocked.
    }
  }

  return [theme, selectTheme] as const;
}
