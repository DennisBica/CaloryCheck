"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";

export type Theme = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  resolvedTheme: ResolvedTheme;
}

const STORAGE_KEY = "opencalory-theme";
const DEFAULT_THEME: Theme = "dark";

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const themeListeners = new Set<() => void>();
const fallbackThemeStore = new Map<string, Theme>();

function notifyThemeListeners() {
  for (const listener of themeListeners) {
    listener();
  }
}

function readStoredTheme(storageKey: string, fallback: Theme): Theme {
  if (typeof window === "undefined") return fallback;
  const fallbackSaved = fallbackThemeStore.get(storageKey);
  if (fallbackSaved) {
    return fallbackSaved;
  }
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === "dark" || saved === "light" || saved === "system") {
      return saved;
    }
  } catch {
    // localStorage unavailable
  }
  return fallback;
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) {
    return "dark";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme === "system") {
    return getSystemTheme();
  }
  return theme;
}

function subscribeThemeStore(storageKey: string, onChange: () => void): () => void {
  themeListeners.add(onChange);
  if (typeof window === "undefined") {
    return () => {
      themeListeners.delete(onChange);
    };
  }

  const handleStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === storageKey) {
      onChange();
    }
  };
  window.addEventListener("storage", handleStorage);

  const mediaQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : null;
  if (mediaQuery) {
    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", onChange);
    } else if (mediaQuery.addListener) {
      mediaQuery.addListener(onChange);
    }
  }

  return () => {
    themeListeners.delete(onChange);
    window.removeEventListener("storage", handleStorage);
    if (mediaQuery) {
      if (mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener("change", onChange);
      } else if (mediaQuery.removeListener) {
        mediaQuery.removeListener(onChange);
      }
    }
  };
}

let themeTransitionTimer: ReturnType<typeof setTimeout> | null = null;

function applyThemeClass(resolved: ResolvedTheme, animate = false) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const currentIsLight = root.classList.contains("light");
  const currentIsDark = root.classList.contains("dark");
  const changed =
    (resolved === "light" && !currentIsLight) ||
    (resolved === "dark" && !currentIsDark);

  if (animate && changed) {
    root.classList.add("theme-transitioning");
    if (themeTransitionTimer) {
      clearTimeout(themeTransitionTimer);
    }
    themeTransitionTimer = setTimeout(() => {
      root.classList.remove("theme-transitioning");
      themeTransitionTimer = null;
    }, 460);
  }

  root.classList.remove("light", "dark");
  root.classList.add(resolved);

  // Sync iOS Safari status-bar / bottom-bar tint with the active in-app theme
  const themeColor = resolved === "light" ? "#f2f4f8" : "#1e2229";
  const existing = document.querySelectorAll('meta[name="theme-color"]');
  if (existing.length > 0) {
    existing.forEach((meta) => {
      meta.setAttribute("content", themeColor);
    });
  } else {
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = themeColor;
    document.head.appendChild(meta);
  }
}

export function ThemeProvider({
  children,
  defaultTheme = DEFAULT_THEME,
  storageKey = STORAGE_KEY,
}: {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
}) {
  const subscribe = useCallback(
    (onChange: () => void) => subscribeThemeStore(storageKey, onChange),
    [storageKey]
  );

  const theme = useSyncExternalStore(
    subscribe,
    () => readStoredTheme(storageKey, defaultTheme),
    () => defaultTheme
  );

  const resolvedTheme = useSyncExternalStore<ResolvedTheme>(
    subscribe,
    () => resolveTheme(readStoredTheme(storageKey, defaultTheme)),
    () => (defaultTheme === "light" ? "light" : "dark")
  );

  useEffect(() => {
    applyThemeClass(resolvedTheme);
  }, [resolvedTheme]);

  const setTheme = useCallback(
    (newTheme: Theme) => {
      try {
        window.localStorage.setItem(storageKey, newTheme);
        fallbackThemeStore.delete(storageKey);
      } catch {
        // localStorage unavailable (restricted iframe / quota)
        fallbackThemeStore.set(storageKey, newTheme);
      }
      applyThemeClass(resolveTheme(newTheme), true);
      notifyThemeListeners();
    },
    [storageKey]
  );

  return (
    <ThemeContext.Provider value={{ theme, setTheme, resolvedTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextType {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}

export function useOptionalTheme(): ThemeContextType | null {
  return useContext(ThemeContext) ?? null;
}
