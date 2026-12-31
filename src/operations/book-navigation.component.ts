import { BreakpointObserver } from "@angular/cdk/layout";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  viewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatBadgeModule } from "@angular/material/badge";
import { MatButtonModule } from "@angular/material/button";
import { MatDividerModule } from "@angular/material/divider";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { DeviceSettings } from "../device-preferences";
import { Icon } from "../ui";
import type { Section } from "./model";
import { TabBarComponent } from "./tab-bar.component";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { reportChoices, toolLabel, type actions } from "./navigation";

type Items = ReturnType<typeof actions>;
@Component({
  selector: "nx-book-navigation",
  imports: [
    Icon,
    MatBadgeModule,
    MatButtonModule,
    MatDividerModule,
    MatMenuModule,
    MatTooltipModule,
    TabBarComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./book-navigation.component.html",
  styleUrl: "./book-navigation.component.scss",
})
export class BookNavigationComponent {
  readonly page = input.required<Section | "ledger">();
  readonly items = input.required<Items>();
  readonly groups = input.required<{ title: string; items: Items }[]>();
  readonly compact = input(false);
  readonly bar = input(false);
  /** How many things are waiting, for the number next to Tareas pendientes. */
  readonly pending = input(0);
  readonly pendingText = computed(() => {
    const count = this.pending();
    return !count
      ? ""
      : count === 1
        ? "1 aviso pendiente"
        : count + " avisos pendientes";
  });
  readonly selectionPending = input(false);
  readonly selected = output<string>();
  readonly settings = output();
  private readonly device = inject(DeviceSettings);
  private readonly wide = toSignal(
    inject(BreakpointObserver).observe("(min-width: 1440px)"),
  );
  private readonly wideEnough = toSignal(
    inject(BreakpointObserver).observe("(width > 1050px)"),
  );
  /** On a tablet held upright the rail stays narrow whatever the preference. */
  readonly roomy = computed(() => !!this.wideEnough()?.matches);
  readonly expanded = computed(() => {
    if (!this.roomy()) return false;
    const mode = this.device.value().sidebar;
    return mode === "auto" ? !!this.wide()?.matches : mode === "expanded";
  });
  readonly reportActive = computed(
    () => this.page() === "analysis" || this.page() === "package",
  );
  readonly reportEnabled = computed(
    () =>
      !!this.items()
        .find((item) => item.id === "analysis")
        ?.enabled(),
  );
  readonly reports = reportChoices;
  readonly label = toolLabel;
  private readonly dialogs = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  private readonly destroy = inject(DestroyRef);
  async showCompact() {
    try {
      const { CompactNavigationComponent } =
        await import("./compact-navigation.component");
      if (this.destroy.destroyed || this.dialogs.openDialogs.length) return;
      const ref = this.dialogs.open(CompactNavigationComponent, {
        data: this,
        width: "420px",
        maxWidth: "calc(100vw - 20px)",
        height: "540px",
        maxHeight: "calc(100dvh - 24px)",
        ariaLabelledBy: "compact-navigation",
        autoFocus: "first-heading",
        delayFocusTrap: false,
      });
      const unregister = this.destroy.onDestroy(() => ref.close());
      ref.afterClosed().subscribe((id) => {
        if (this.destroy.destroyed) return;
        unregister();
        if (id) this.selected.emit(id);
      });
    } catch {
      this.snack.open(
        "No se pudo abrir la navegación. Vuelve a intentarlo.",
        "Cerrar",
      );
    }
  }
  private readonly railElement =
    viewChild<ElementRef<HTMLElement>>("railElement");
  private readonly marker = viewChild<ElementRef<HTMLElement>>("marker");
  constructor() {
    // One marker travels between sections instead of each item drawing its own.
    afterRenderEffect(() => {
      this.page();
      this.expanded();
      this.items();
      const marker = this.marker()?.nativeElement;
      const current =
        this.railElement()?.nativeElement.querySelector<HTMLElement>(
          ".rail-item:is([aria-current], .current-tool)",
        );
      if (!marker) return;
      marker.hidden = !current;
      if (current)
        marker.style.transform = `translateY(${current.offsetTop}px)`;
    });
  }
  toggleRail() {
    this.device.update({ sidebar: this.expanded() ? "compact" : "expanded" });
  }
}
