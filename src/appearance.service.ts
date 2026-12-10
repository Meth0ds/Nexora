import { DestroyRef, Injectable, inject, signal } from "@angular/core";
import { desktop } from "./api";

type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

// The startup script in public/theme-init.js reads the same key before Angular.
const storageKey = "nexora.theme";

@Injectable({ providedIn: "root" })
export class AppearanceService {
  private readonly root = document.documentElement;
  private readonly systemTheme = matchMedia("(prefers-color-scheme: dark)");
  private readonly reducedMotion = matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  private readonly forcedColors = matchMedia("(forced-colors: active)");
  private readonly destroy = inject(DestroyRef);
  private readonly selected = signal<ThemePreference>(this.initialPreference());
  private readonly temporary = signal(false);
  readonly preference = this.selected.asReadonly();
  readonly sessionOnly = this.temporary.asReadonly();
  private reveal?: { theme: Theme; view: ViewTransition };
  private transitionTimer?: ReturnType<typeof setTimeout>;
  private syncingNative = false;
  private nativePreference: ThemePreference = "system";

  constructor() {
    this.apply(false);
    this.systemTheme.addEventListener("change", this.onSystemTheme);
    this.reducedMotion.addEventListener("change", this.onAnimationPolicy);
    this.forcedColors.addEventListener("change", this.onAnimationPolicy);
    this.destroy.onDestroy(() => {
      this.systemTheme.removeEventListener("change", this.onSystemTheme);
      this.reducedMotion.removeEventListener("change", this.onAnimationPolicy);
      this.forcedColors.removeEventListener("change", this.onAnimationPolicy);
      this.cancelReveal();
      this.stopTransition();
    });
    void this.syncNative();
  }

  setPreference(value: ThemePreference, origin?: HTMLElement) {
    if (value !== "light" && value !== "dark" && value !== "system") return;
    this.selected.set(value);
    try {
      localStorage.setItem(storageKey, value);
      this.temporary.set(false);
    } catch {
      this.temporary.set(true);
    }
    this.apply(true, origin);
    void this.syncNative();
  }

  private initialPreference(): ThemePreference {
    const value = this.root.dataset.themePreference;
    return value === "light" || value === "dark" ? value : "system";
  }

  private readonly onSystemTheme = () => {
    if (this.preference() === "system") this.apply(true);
  };

  private readonly onAnimationPolicy = () => {
    if (!this.reducedMotion.matches && !this.forcedColors.matches) return;
    const pending = this.reveal;
    this.cancelReveal();
    this.stopTransition();
    if (pending) this.root.dataset.theme = pending.theme;
  };

  private apply(animate: boolean, origin?: HTMLElement) {
    const preference = this.preference();
    const theme: Theme =
      preference === "system"
        ? this.systemTheme.matches
          ? "dark"
          : "light"
        : preference;
    this.root.dataset.themePreference = preference;
    if (this.reveal?.theme === theme) return;
    this.cancelReveal();
    if (this.root.dataset.theme === theme) return;
    this.stopTransition();
    if (animate && !this.reducedMotion.matches && !this.forcedColors.matches) {
      if (
        typeof document.startViewTransition === "function" &&
        !document.hidden
      ) {
        this.startReveal(theme, origin?.getBoundingClientRect());
        return;
      }
      this.root.classList.add("theme-transition");
      // Resolve the previous colors on the whole page before switching palettes.
      void this.root.offsetWidth;
      this.transitionTimer = setTimeout(() => this.stopTransition(), 440);
    }
    this.root.dataset.theme = theme;
  }

  private startReveal(theme: Theme, origin?: DOMRect) {
    const width = this.root.clientWidth;
    const height = this.root.clientHeight;
    const x = origin ? origin.left + origin.width / 2 : width / 2;
    const y = origin ? origin.top + origin.height / 2 : height / 2;
    const radius = Math.hypot(
      Math.max(Math.abs(x), Math.abs(width - x)),
      Math.max(Math.abs(y), Math.abs(height - y)),
    );
    this.root.style.setProperty("--theme-origin", `${x}px ${y}px`);
    this.root.style.setProperty("--theme-radius", `${Math.ceil(radius) + 1}px`);
    this.root.classList.add("theme-reveal");
    const view = document.startViewTransition(() => {
      if (this.reveal?.view === view) this.root.dataset.theme = theme;
    });
    this.reveal = { theme, view };
    // Skipped transitions can reject ready and still run the update callback.
    void view.ready.catch(() => {});
    void view.finished.then(() => {
      if (this.reveal?.view !== view) return;
      this.reveal = undefined;
      this.root.classList.remove("theme-reveal");
    });
  }

  private cancelReveal() {
    this.reveal?.view.skipTransition();
    this.reveal = undefined;
    this.root.classList.remove("theme-reveal");
  }

  private stopTransition() {
    clearTimeout(this.transitionTimer);
    this.root.classList.remove("theme-transition");
  }

  private async syncNative() {
    if (!desktop || this.syncingNative) return;
    this.syncingNative = true;
    try {
      while (
        !this.destroy.destroyed &&
        this.nativePreference !== this.preference()
      ) {
        // Changing NSWindow appearance during the reveal can repaint the webview.
        if (this.reveal) {
          await this.reveal.view.finished;
          continue;
        }
        const preference = this.preference();
        this.nativePreference = preference;
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          await getCurrentWindow().setTheme(
            preference === "system" ? null : preference,
          );
        } catch {
          // A native theme error must not undo the selected webview theme.
        }
        if (!this.destroy.destroyed && this.preference() === "system")
          this.apply(true);
      }
    } finally {
      this.syncingNative = false;
    }
  }
}
