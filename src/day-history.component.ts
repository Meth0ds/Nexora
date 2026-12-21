import { MatExpansionModule } from "@angular/material/expansion";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { DeviceSettings } from "./device-preferences";
import { Icon } from "./ui";
import { api } from "./api";
import { errorText } from "./book.service";
import {
  auditRecord,
  changeDay,
  changeTime,
  dayHistoryActions,
  eventTitle,
} from "./history-model";
import { money } from "./money";
import type { HistoryItem, HistoryPage } from "./types";

function safeRecord(raw: string | null) {
  try {
    return auditRecord(raw);
  } catch {
    return {};
  }
}

const amounts = [
  ["opening_cents", "Saldo inicial"],
  ["expected_cents", "Saldo esperado"],
  ["counted", "Efectivo contado"],
  ["difference_cents", "Diferencia"],
  ["cents", "Saldo guardado"],
  ["unassigned_cents", "Sin asignar en el desglose"],
] as const;

@Component({
  selector: "nx-day-history",
  imports: [MatExpansionModule, MatButtonModule, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3>Historial de esta jornada</h3>
    @if (error()) {
      <p role="alert">{{ error() }}</p>
    }
    @if (loading()) {
      <p role="status">Cargando historial…</p>
    }
    @if (!events().length && !loading() && !error()) {
      <p>Todavía no hay cierres registrados.</p>
    }
    <ol class="day-events">
      @for (event of events(); track event.item.id) {
        <li>
          <mat-expansion-panel class="nx-disclosure event-panel">
            <mat-expansion-panel-header
              ><mat-panel-title>
                <span class="marker" [class.closed]="event.closing">
                  <nx-icon [name]="event.icon" />
                </span>
                <span class="summary">
                  <strong>{{ event.title }}</strong>
                  <time [attr.datetime]="event.item.occurred_at"
                    >{{ dayLabel(event.item.occurred_at) }} ·
                    {{ timeLabel(event.item.occurred_at) }}</time
                  >
                  @if (event.reason) {
                    <span class="reason">{{ event.reason }}</span>
                  }
                </span>
              </mat-panel-title></mat-expansion-panel-header
            >
            @if (event.reopening && event.amounts.length) {
              <h4>Datos del cierre anterior</h4>
            }
            @if (event.amounts.length) {
              <dl class="facts">
                @for (row of event.amounts; track row.label) {
                  <div>
                    <dt>{{ row.label }}</dt>
                    <dd>{{ row.value }}</dd>
                  </div>
                }
              </dl>
            }
            @if (event.boxes.length) {
              <h4>Desglose por caja</h4>
              <dl class="facts">
                @for (box of event.boxes; track box.id) {
                  <div>
                    <dt>{{ box.name }}</dt>
                    <dd>{{ box.value }}</dd>
                  </div>
                }
              </dl>
            } @else if (event.closing) {
              <p>
                {{
                  event.hasBreakdown
                    ? "Sin desglose por caja"
                    : "Desglose no registrado en esta versión"
                }}
              </p>
            }
            @if (event.protection) {
              <p>{{ event.protection }}</p>
            }
            @if (event.revision) {
              <p>
                Revisión {{ event.revision
                }}{{
                  event.previousRevision
                    ? " · anterior " + event.previousRevision
                    : ""
                }}
              </p>
            }
            @if (event.cashCount) {
              <mat-expansion-panel class="count-reference nx-disclosure">
                <mat-expansion-panel-header
                  ><mat-panel-title
                    >Ver recuento guardado</mat-panel-title
                  ></mat-expansion-panel-header
                >

                @if (event.denominations.length) {
                  <dl class="facts">
                    @for (row of event.denominations; track $index) {
                      <div>
                        <dt>{{ row.value }}</dt>
                        <dd>{{ row.quantity }}</dd>
                      </div>
                    }
                  </dl>
                } @else {
                  <p>El recuento de esta versión se muestra como un total.</p>
                }
              </mat-expansion-panel>
            }
            @if (event.authorization) {
              <p>Autorización · {{ event.authorization }}</p>
            }
            @if (event.pending !== null) {
              <p>Recaudaciones pendientes de reparto · {{ event.pending }}</p>
            }
            @if (event.closedAt && !event.closing) {
              <p>
                Cierre anterior del {{ dayLabel(event.closedAt) }} a las
                {{ timeLabel(event.closedAt) }}.
              </p>
            }
            @if (event.movement && canReveal()) {
              <button
                mat-button
                type="button"
                (click)="reveal.emit(event.movement)"
              >
                Ver {{ event.adjustment ? "ajuste" : "movimiento corregido" }}
              </button>
            }
            @if (event.operation || event.cashCount) {
              <mat-expansion-panel class="nx-disclosure">
                <mat-expansion-panel-header>
                  <mat-panel-title>Referencias de auditoría</mat-panel-title>
                </mat-expansion-panel-header>
                @if (event.operation) {
                  <p class="meta">Operación {{ event.operation }}</p>
                }
                @if (event.cashCount) {
                  <p class="meta">Arqueo {{ event.cashCount }}</p>
                }
              </mat-expansion-panel>
            }
          </mat-expansion-panel>
        </li>
      }
    </ol>
    @if (error() || cursor() !== null) {
      <button
        mat-button
        type="button"
        [disabled]="loading()"
        (click)="load(error() ? failedCursor() : cursor())"
      >
        {{
          error()
            ? "Reintentar historial de la jornada"
            : "Ver cambios anteriores de la jornada"
        }}
      </button>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    h3,
    h4 {
      margin: 0 0 10px;
      color: var(--navy);
      font: var(--mat-sys-title-medium);
    }
    h4 {
      font: var(--mat-sys-title-small);
    }
    .day-events {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .day-events li,
    .event-panel .nx-disclosure {
      margin: 10px 0;
    }
    .event-panel > mat-expansion-panel-header mat-panel-title {
      display: flex;
      gap: 12px;
      align-items: flex-start;
    }
    .marker {
      display: grid;
      place-items: center;
      flex: 0 0 36px;
      height: 36px;
      border-radius: 50%;
      color: var(--navy);
      background: var(--surface-subtle);
    }
    .marker.closed {
      background: var(--tint);
      color: var(--teal);
    }
    .summary {
      display: grid;
      min-width: 0;
      gap: 2px;
    }
    .summary strong {
      font: var(--mat-sys-title-small);
      color: var(--navy);
    }
    .reason {
      font: var(--mat-sys-body-medium);
      white-space: pre-wrap;
    }
    time,
    .meta {
      color: var(--muted);
      font: var(--mat-sys-body-small);
      font-variant-numeric: tabular-nums;
    }
    .event-panel p {
      margin: 8px 0;
      font-size: 14px;
    }
    .facts {
      margin: 0 0 14px;
      font: var(--mat-sys-body-medium);
    }
    .facts div {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      padding: 6px 0;
      border-top: 1px solid var(--line);
    }
    dt {
      color: var(--muted);
    }
    dd {
      margin: 0 0 0 auto;
      color: var(--navy);
      font: var(--mat-sys-title-small);
      font-variant-numeric: tabular-nums;
    }
    @container (max-width:380px) {
      .marker {
        display: none;
      }
      time {
        letter-spacing: normal;
      }
    }
  `,
})
export class DayHistoryComponent {
  readonly day = input.required<string>();
  readonly canReveal = input(false);
  readonly reveal = output<string>();
  readonly items = signal<HistoryItem[]>([]);
  readonly cursor = signal<number | null>(null);
  readonly failedCursor = signal<number | null>(null);
  readonly loading = signal(false);
  readonly error = signal("");
  readonly dayLabel = changeDay;
  readonly timeLabel = changeTime;
  private readonly destroy = inject(DestroyRef);
  private request = 0;
  private readonly device = inject(DeviceSettings);
  private amount(value: string | bigint) {
    return this.device.value().privacy ? "••••" : money(value);
  }

  readonly events = computed(() =>
    this.items().map((item) => {
      const after = safeRecord(item.after_json);
      const before = safeRecord(item.before_json);
      const text = (value: unknown) => (typeof value === "string" ? value : "");
      const closing =
        item.action === "cierre de jornada" ||
        item.action === "cierre revisado";
      const reopening = item.action === "reapertura de jornada";
      const snapshot = reopening ? before : after;
      return {
        item,
        title: eventTitle(item, []),
        reason: text(after["reason"]),
        closing,
        reopening,
        icon: closing
          ? "check"
          : reopening
            ? "restore"
            : after["adjustment_id"]
              ? "chart"
              : "history",
        amounts: amounts.flatMap(([key, label]) => {
          const cents = text(snapshot[key]);
          return /^-?\d+$/.test(cents)
            ? [{ label, value: this.amount(cents) }]
            : [];
        }),
        boxes: Array.isArray(snapshot["box_count"])
          ? snapshot["box_count"].flatMap((row) =>
              row &&
              typeof row.name === "string" &&
              typeof row.box_id === "string" &&
              /^\d+$/.test(row.cents)
                ? [
                    {
                      id: row.box_id as string,
                      name: row.name as string,
                      value: this.amount(row.cents),
                    },
                  ]
                : [],
            )
          : [],
        hasBreakdown: Object.hasOwn(snapshot, "box_count"),
        pending:
          typeof after["pending_count"] === "number"
            ? after["pending_count"]
            : null,
        protection:
          typeof after["protected"] === "boolean"
            ? (after["protected"] ? "Protegida con clave" : "Sin clave") +
              (after["protection_change"]
                ? " · " + text(after["protection_change"])
                : "")
            : "",
        revision:
          typeof after["revision"] === "number" ? after["revision"] : null,
        previousRevision:
          typeof before["revision"] === "number" ? before["revision"] : null,
        cashCount: text(snapshot["cash_count_id"]),
        denominations: Array.isArray(snapshot["denominations"])
          ? snapshot["denominations"].flatMap((row) =>
              row &&
              Number.isSafeInteger(row.cents) &&
              row.cents > 0 &&
              Number.isSafeInteger(row.quantity) &&
              row.quantity > 0
                ? [
                    {
                      value: this.amount(BigInt(row.cents)),
                      quantity: row.quantity as number,
                    },
                  ]
                : [],
            )
          : [],
        authorization: text(after["authorization"]),
        operation: text(after["operation"]),
        closedAt: text(before["closed_at"]),
        movement: text(after["movement_id"]) || text(after["adjustment_id"]),
        adjustment: !!after["adjustment_id"],
      };
    }),
  );

  constructor() {
    effect(() => {
      const day = this.day();
      void this.load(null, day);
    });
  }

  async load(cursor: number | null, day = this.day()) {
    const request = ++this.request;
    this.loading.set(true);
    this.error.set("");
    try {
      const page: HistoryPage = await api.history({
        entry_id: null,
        before: cursor,
        text: "",
        from: null,
        until: null,
        accounting_date: day,
        day_events_only: true,
        actions: [...dayHistoryActions],
      });
      if (this.destroy.destroyed || request !== this.request) return;
      this.items.set(
        cursor === null ? page.items : [...this.items(), ...page.items],
      );
      this.cursor.set(page.next_before);
    } catch (issue) {
      if (this.destroy.destroyed || request !== this.request) return;
      this.failedCursor.set(cursor);
      this.error.set(errorText(issue));
    } finally {
      if (!this.destroy.destroyed && request === this.request)
        this.loading.set(false);
    }
  }
}
