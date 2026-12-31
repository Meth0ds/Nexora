import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  input,
  output,
} from "@angular/core";
import { MatRippleModule } from "@angular/material/core";
import { Icon } from "../ui";
import type { Section } from "./model";
import type { actions } from "./navigation";

const direct = [
  ["overview", "Resumen"],
  ["ledger", "Libro"],
  ["days", "Jornadas"],
  ["documents", "Documentos"],
] as const;

/** The sections within reach of the thumb. Steps aside while the book is read. */
@Component({
  selector: "nx-tab-bar",
  imports: [Icon, MatRippleModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav aria-label="Secciones del libro">
      <span
        class="marker"
        aria-hidden="true"
        [style.transform]="'translateX(' + place() * 100 + '%)'"
        ><i></i
      ></span>
      @for (tab of tabs(); track tab.id) {
        <button
          type="button"
          matRipple
          [matRippleCentered]="true"
          [attr.aria-label]="tab.title"
          [attr.aria-current]="tab.id === page() ? 'page' : null"
          [disabled]="!tab.enabled()"
          (click)="selected.emit(tab.id)"
        >
          <nx-icon [name]="tab.icon" /><span>{{ tab.short }}</span>
        </button>
      }
      <button
        type="button"
        matRipple
        [matRippleCentered]="true"
        aria-haspopup="dialog"
        [class.elsewhere]="place() === tabs().length"
        (click)="menu.emit()"
      >
        <nx-icon name="menu" /><span>Menú</span>
        @if (pending()) {
          <b aria-hidden="true">{{ pending() }}</b>
          <span class="sr-only">{{ pendingText() }}</span>
        }
      </button>
    </nav>
  `,
  styles: `
    :host {
      position: fixed;
      inset: auto 0 0;
      z-index: 6;
      display: block;
      background: var(--surface);
      border-top: 1px solid var(--line);
      padding-block-end: env(safe-area-inset-bottom);
      transform: translateY(var(--tab-bar-away, 0));
    }
    nav {
      position: relative;
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      height: 56px;
    }
    button {
      position: relative;
      display: grid;
      justify-items: center;
      align-content: center;
      gap: 5px;
      min-width: 0;
      padding: 0;
      border: 0;
      background: none;
      color: var(--muted);
      font-size: 12px;
      font-weight: 500;
      line-height: 16px;
      -webkit-tap-highlight-color: transparent;
    }
    @media (width < 360px) {
      button {
        font-size: 11px;
        letter-spacing: -0.2px;
      }
    }
    button[aria-current],
    .elsewhere {
      color: var(--teal);
      font-weight: 600;
    }
    button:disabled {
      opacity: 0.5;
    }
    button:focus-visible {
      outline: 2px solid var(--teal);
      outline-offset: -3px;
      border-radius: var(--radius-control);
    }
    nx-icon {
      width: 22px;
      height: 22px;
    }
    .marker {
      position: absolute;
      inset: 0 auto auto 0;
      width: 20%;
      height: 32px;
      display: grid;
      place-items: end center;
      pointer-events: none;
    }
    .marker i {
      width: 52px;
      height: 28px;
      border-radius: 14px;
      background: var(--nav-selected);
    }
    b {
      position: absolute;
      top: 3px;
      inset-inline-start: calc(50% + 5px);
      min-width: 18px;
      padding-inline: 4px;
      border-radius: 9px;
      background: var(--teal);
      color: var(--surface);
      font: 700 12px/18px var(--mat-sys-label-medium-font);
      text-align: center;
      box-shadow: 0 0 0 2px var(--surface);
    }
    @media (prefers-reduced-motion: no-preference) {
      :host {
        transition: transform 240ms var(--motion-emphasized);
      }
      .marker {
        transition: transform 320ms var(--motion-emphasized);
      }
      button[aria-current] nx-icon {
        animation: tab-in 260ms var(--motion-emphasized);
      }
    }
    @keyframes tab-in {
      from {
        transform: scale(0.82);
      }
    }
    @media (forced-colors: active) {
      .marker i {
        background: Highlight;
      }
    }
  `,
})
export class TabBarComponent {
  readonly page = input.required<Section | "ledger">();
  readonly items = input.required<ReturnType<typeof actions>>();
  readonly pending = input(0);
  readonly pendingText = input("");
  readonly selected = output<string>();
  readonly menu = output();
  readonly tabs = computed(() =>
    direct.flatMap(([id, short]) => {
      const item = this.items().find((item) => item.id === id);
      return item ? [{ ...item, short }] : [];
    }),
  );
  readonly place = computed(() => {
    const index = this.tabs().findIndex((tab) => tab.id === this.page());
    return index < 0 ? this.tabs().length : index;
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const root = document.documentElement;
    let last = scrollY;
    const follow = () => {
      const top = scrollY;
      const end = root.scrollHeight - innerHeight - top < 24;
      // Small tremors of the finger do not count.
      if (Math.abs(top - last) < 10 && top > 0 && !end) return;
      root.toggleAttribute(
        "data-reading",
        top > last &&
          top > 120 &&
          !end &&
          !host.contains(document.activeElement),
      );
      last = top;
    };
    addEventListener("scroll", follow, { passive: true });
    inject(DestroyRef).onDestroy(() => {
      removeEventListener("scroll", follow);
      root.removeAttribute("data-reading");
    });
  }
}
