import { ChangeDetectionStrategy, Component, input } from "@angular/core";

export type ProtectionArt = "open" | "closed" | "working";

/** The user's book and its strap: the same picture wherever it is protected. */
@Component({
  selector: "nx-protection-art",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "aria-hidden": "true", "[attr.data-state]": "state()" },
  template: `<svg viewBox="0 0 120 104" focusable="false" fill="none">
    <ellipse class="ground" cx="58" cy="96" rx="44" ry="5" />
    <path class="pages" d="M34 14h58a5 5 0 0 1 5 5v66a5 5 0 0 1-5 5H34z" />
    <path
      class="cover"
      d="M31 8h54a8 8 0 0 1 8 8v64a8 8 0 0 1-8 8H31a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6z"
    />
    <path class="spine" d="M34 8v80" />
    <path
      class="thread"
      pathLength="100"
      d="M44 28c7 0 6-6 13-6s7 9 14 9 6-7 12-7"
    />
    <path class="strap" d="M22 54h76" />
    <g class="lock">
      <path class="shackle" d="M69 51v-8a8 8 0 0 1 16 0v8" />
      <rect class="body" x="63" y="49" width="28" height="23" rx="6" />
      <path class="hole" d="M77 58v5" />
    </g>
  </svg>`,
  styles: `
    :host {
      --book: #0b2a3c;
      display: block;
      flex: none;
      inline-size: 120px;
    }
    :host-context([data-theme="dark"]) {
      --book: #1d4a5e;
    }
    svg {
      display: block;
      inline-size: 100%;
      overflow: visible;
    }
    .ground {
      fill: var(--elevation-shadow);
    }
    .pages {
      fill: var(--surface);
      stroke: var(--reference-edge);
    }
    .cover {
      fill: var(--book);
    }
    .spine {
      stroke: #fff3;
    }
    .thread {
      stroke: var(--brand);
      stroke-width: 3;
      stroke-linecap: round;
      stroke-dasharray: 100;
    }
    .strap {
      stroke: var(--teal);
      stroke-width: 9;
      transform-origin: 22px 54px;
    }
    .shackle {
      stroke: var(--teal);
      stroke-width: 5;
      stroke-linecap: round;
      transform-origin: 85px 51px;
    }
    .body {
      fill: var(--mat-sys-primary-container);
      stroke: var(--teal);
      stroke-width: 2.5;
    }
    .hole {
      stroke: var(--teal);
      stroke-width: 4;
      stroke-linecap: round;
    }
    :host([data-state="open"]) {
      .strap {
        transform: scaleX(0.16);
      }
      .shackle {
        transform: translateY(-6px) rotate(24deg);
      }
      .lock {
        transform: translate(8px, 12px);
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      .strap,
      .lock {
        transition: transform 520ms var(--motion-emphasized);
      }
      /* First the strap goes round the book, then the lock snaps shut. */
      .shackle {
        transition: transform 360ms 420ms cubic-bezier(0.34, 1.7, 0.5, 1);
      }
      :host([data-state="open"]) .shackle {
        transition-delay: 0ms;
      }
      :host([data-state="working"]) .thread {
        stroke-dasharray: 34 16;
        animation: thread-run 1100ms linear infinite;
      }
    }
    @keyframes thread-run {
      to {
        stroke-dashoffset: -50;
      }
    }
  `,
})
export class ProtectionArtComponent {
  readonly state = input<ProtectionArt>("closed");
}
