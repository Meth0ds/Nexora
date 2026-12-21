import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { settingsIndex, type SettingsSection } from "./settings-index";
import { iconPaths } from "./material-icons";

// One illustration per group. The emblem identifies the active section.
@Component({
  selector: "nx-settings-art",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "aria-hidden": "true" },
  template: ` <svg viewBox="0 0 170 100" focusable="false" fill="none">
    <ellipse cx="92" cy="85" rx="66" ry="7" class="wash" />
    <circle cx="92" cy="45" r="44" class="wash" />
    <path
      d="M15 43h10m-5-5v10m118-26h8m-4-4v8"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    />
    <circle cx="38" cy="20" r="3" fill="currentColor" />
    <circle cx="156" cy="46" r="3" class="ink" />
    @let entry = catalog[section()];
    @switch (entry[2]) {
      @case ("Este libro") {
        <g transform="rotate(-9 83 48)">
          <rect x="44" y="12" width="71" height="74" rx="8" class="ink" />
          <rect
            x="49"
            y="8"
            width="68"
            height="74"
            rx="7"
            fill="currentColor"
          />
          <rect x="59" y="12" width="62" height="66" rx="5" class="paper" />
          <path
            d="M70 26h25M70 36h39M70 45h39M70 54h39M70 63h39M95 36v27"
            stroke="currentColor"
            stroke-opacity=".46"
            stroke-width="2"
            stroke-linecap="round"
          />
          <path d="M99 12v15l5-3 5 3V12" class="ink" />
          <path
            d="M43 24h11m-11 13h11m-11 13h11m-11 13h11"
            stroke="var(--surface)"
            stroke-width="3"
            stroke-linecap="round"
          />
        </g>
      }
      @case ("Este equipo") {
        <path class="ink" d="M76 65h20l3 15H73zM61 79h50v4H61z" />
        <rect x="32" y="14" width="108" height="60" rx="8" class="ink" />
        <rect x="36" y="18" width="100" height="51" rx="5" class="paper" />
        <rect x="39" y="21" width="27" height="45" rx="3" class="wash" />
        <path
          d="M45 30h15m-15 9h9m-9 9h12m-12 9h11M74 43h48m-48 9h27"
          stroke="currentColor"
          stroke-linecap="round"
          stroke-width="3"
        />
        <rect x="73" y="24" width="49" height="12" rx="3" class="wash" />
      }
      @case ("Protección") {
        <rect x="38" y="18" width="88" height="65" rx="12" class="ink" />
        <rect
          x="44"
          y="12"
          width="86"
          height="66"
          rx="10"
          fill="currentColor"
        />
        <rect x="51" y="19" width="72" height="52" rx="7" class="paper" />
        <circle cx="83" cy="45" r="20" class="wash" />
        <circle cx="83" cy="45" r="13" stroke="currentColor" stroke-width="4" />
        <path
          d="M83 29v15l-13 9m26 0-13-9m28-12v7m0 12v7"
          stroke="currentColor"
          stroke-width="4"
          stroke-linecap="round"
        />
      }
      @default {
        <g transform="rotate(-12 86 46)">
          <rect x="40" y="26" width="84" height="54" rx="8" class="ink" />
          <rect
            x="48"
            y="17"
            width="84"
            height="54"
            rx="8"
            fill="currentColor"
          />
          <rect x="54" y="23" width="72" height="42" rx="5" class="paper" />
          <path
            d="M66 54V34l18 20V34"
            stroke="currentColor"
            stroke-width="5"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
          <path
            d="M96 37h19m-19 8h13"
            stroke="currentColor"
            stroke-width="3"
            stroke-linecap="round"
          />
        </g>
      }
    }
    <circle
      cx="128"
      cy="68"
      r="21"
      fill="currentColor"
      stroke="var(--surface)"
      stroke-width="3"
    />
    <path
      [attr.d]="icons[entry[1]]"
      transform="translate(116 80) scale(.025)"
      fill="var(--surface)"
    />
  </svg>`,
  styles: `
    :host {
      display: block;
      color: var(--teal);
      pointer-events: none;
    }
    svg {
      width: 100%;
      display: block;
    }
    .ink {
      fill: var(--navy);
    }
    .paper {
      fill: var(--surface);
    }
    .wash {
      fill: currentColor;
      opacity: 0.13;
    }
  `,
})
export class SettingsSectionArt {
  readonly section = input.required<SettingsSection>();
  readonly catalog = settingsIndex;
  readonly icons = iconPaths;
}
