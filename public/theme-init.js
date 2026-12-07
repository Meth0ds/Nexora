// Set the theme before Angular or the startup screen is painted.
(() => {
  let preference = "system";
  try {
    const saved = localStorage.getItem("nexora.theme");
    if (saved === "light" || saved === "dark") preference = saved;
  } catch {
    // The operating system remains the fallback when storage is unavailable.
  }
  const root = document.documentElement;
  root.dataset.themePreference = preference;
  root.dataset.theme =
    preference === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : preference;
})();
