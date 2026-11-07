import { Component, ChangeDetectionStrategy, input } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatSelectModule } from "@angular/material/select";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatDialogModule } from "@angular/material/dialog";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatMenuModule } from "@angular/material/menu";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { ReactiveFormsModule } from "@angular/forms";

export const UI = [
  MatButtonModule,
  MatFormFieldModule,
  MatInputModule,
  MatSelectModule,
  MatCheckboxModule,
  MatDialogModule,
  MatProgressBarModule,
  MatTooltipModule,
  MatMenuModule,
  MatExpansionModule,
  MatButtonToggleModule,
  ReactiveFormsModule,
];
const paths: Record<string, string> = {
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  close: "m6 6 12 12M6 18 18 6",
  down: "M12 5v14m-6-6 6 6 6-6",
  up: "M12 19V5m-6 6 6-6 6 6",
  chevron: "m9 5 7 7-7 7",
  search: "m21 21-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  filter: "M4 6h16M7 12h10M10 18h4",
  print: "M6 9V3h12v6M6 18H3V9h18v9h-3M6 14h12v7H6z",
  settings:
    "M18.74 9.21L21.78 9.92L21.78 14.08L18.74 14.79L18.74 14.79L20.39 17.45L17.45 20.39L14.79 18.74L14.79 18.74L14.08 21.78L9.92 21.78L9.21 18.74L9.21 18.74L6.55 20.39L3.61 17.45L5.26 14.79L5.26 14.79L2.22 14.08L2.22 9.92L5.26 9.21L5.26 9.21L3.61 6.55L6.55 3.61L9.21 5.26L9.21 5.26L9.92 2.22L14.08 2.22L14.79 5.26L14.79 5.26L17.45 3.61L20.39 6.55L18.74 9.21Z M15.2 12a3.2 3.2 0 1 1-6.4 0a3.2 3.2 0 1 1 6.4 0",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  edit: "m15 5 4 4M4 20l4-1L20 7l-4-4L4 15z",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  book: "M4 3h16v18H4zM8 3v18m4-13h4m-4 4h4",
  check: "m5 12 4 4L19 6",
  history: "M3 12a9 9 0 1 0 2-6M3 3v5h5m4-1v5l3 2",
  shield: "m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6",
  file: "M14 2H5v20h14V7zm0 0v5h5M8 12h8m-8 4h8",
  folder: "M3 5h7l2 3h9v12H3z",
};
@Component({
  selector: "nx-icon",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path [attr.d]="path()"/></svg>',
  styles: [
    ":host{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex-shrink:0;vertical-align:middle;line-height:0}svg{display:block;width:100%;height:100%}",
  ],
})
export class Icon {
  name = input("book");
  path = () => paths[this.name()] ?? paths["book"];
}

@Component({
  selector: "nx-error",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '@if (message()) { <div class="error-message" role="alert"><strong>No se ha completado la operación</strong><span>{{message()}}</span></div> }',
})
export class ErrorMessage {
  message = input("");
}
