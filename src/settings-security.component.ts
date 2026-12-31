import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from "@angular/core";
import { ReactiveFormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { BookSecurity } from "./book-security.service";
import { ProtectionArtComponent } from "./protection-art.component";
import type { SettingsProtection } from "./settings-protection";
import { ErrorMessage, Icon } from "./ui";

/** The Security section of Settings: state first, then what can be done. */
@Component({
  selector: "nx-settings-security",
  imports: [
    ErrorMessage,
    Icon,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatSlideToggleModule,
    ProtectionArtComponent,
    ReactiveFormsModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./settings-security.component.html",
  styleUrl: "./settings-security.component.scss",
})
export class SettingsSecurityComponent {
  readonly protection = input.required<SettingsProtection>();
  readonly blocked = input(false);
  readonly security = inject(BookSecurity);
  readonly encrypted = computed(() => !!this.security.state()?.protected);
  readonly presets = [
    [5, "5 min"],
    [15, "15 min"],
    [30, "30 min"],
    [60, "1 hora"],
  ] as const;

  choose(minutes: number) {
    this.protection().autoLockForm.controls.minutes.setValue(minutes);
  }
}
