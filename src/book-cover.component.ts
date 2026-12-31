import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from "@angular/core";

/** A small book of the user's own: its initial and the balance thread. */
@Component({
  selector: "nx-book-cover",
  host: { class: "cover", "aria-hidden": "true" },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (letter of [initial()]; track letter) {
      <span class="initial">{{ letter }}</span>
    }
    <svg viewBox="0 0 40 10">
      <path d="M1 6c6 0 6-4 12-4s7 6 13 6 6-5 13-5" />
    </svg>
  `,
  styles: `
    :host {
      --cover: #0b2a3c;
      position: relative;
      flex: none;
      display: grid;
      place-items: center;
      align-content: center;
      gap: 5px;
      inline-size: 54px;
      block-size: 70px;
      padding-inline-start: 7px;
      border-radius: 4px 9px 9px 4px;
      background: linear-gradient(
        90deg,
        #0004 0 6px,
        #fff2 6px 7px,
        transparent 7px
      );
      background-color: var(--cover);
      box-shadow: 0 4px 12px var(--elevation-shadow);
      color: #fff;
    }
    :host-context([data-theme="dark"]) {
      --cover: #1d4a5e;
    }
    :host(.small) {
      inline-size: 36px;
      block-size: 46px;
      gap: 3px;
      padding-inline-start: 5px;
      border-radius: 3px 6px 6px 3px;
    }
    .initial {
      min-block-size: 1em;
      font: 700 22px/1 var(--mat-sys-title-large-font);
    }
    :host(.small) .initial {
      font-size: 15px;
    }
    svg {
      inline-size: 30px;
      fill: none;
      stroke: var(--brand);
      stroke-width: 2;
      stroke-linecap: round;
    }
    :host(.small) svg {
      inline-size: 20px;
    }
    @media (prefers-reduced-motion: no-preference) {
      .initial {
        animation: letter 260ms var(--motion-emphasized);
      }
    }
    @keyframes letter {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
  `,
})
export class BookCoverComponent {
  readonly name = input.required<string>();
  protected readonly initial = computed(
    () => [...this.name().trim()][0]?.toLocaleUpperCase("es-ES") ?? "",
  );
}
