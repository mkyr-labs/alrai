import { useLayoutEffect, useState } from "react";

export const modes = { light: "Light", dark: "Dark", system: "Match Windows" };
export type Mode = keyof typeof modes;
const preference = "alrai.appearance";

function initialMode(): Mode {
  try {
    const mode = new URLSearchParams(location.search).get("mode") ?? localStorage.getItem(preference);
    if (mode === "light" || mode === "dark") return mode;
  } catch {
    // A window with storage disabled can still follow the computer's colours.
  }
  return "system";
}

export function useAppearance() {
  const [mode, setMode] = useState(initialMode);
  const [saveError, setSaveError] = useState(false);

  useLayoutEffect(() => {
    const windows = matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      document.documentElement.dataset.theme = mode === "system"
        ? (windows.matches ? "dark" : "light")
        : mode;
    }
    apply();
    windows.addEventListener("change", apply);
    return () => windows.removeEventListener("change", apply);
  }, [mode]);

  function choose(next: Mode) {
    setMode(next);
    // A screenshot URL can force a mode until the user picks their own.
    const url = new URL(location.href);
    if (url.searchParams.has("mode")) {
      url.searchParams.delete("mode");
      history.replaceState(null, "", url);
    }
    try {
      localStorage.setItem(preference, next);
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }

  return { mode, choose, saveError };
}
