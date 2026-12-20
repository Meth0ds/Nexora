import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  inject,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatExpansionModule } from "@angular/material/expansion";
import { DeviceSettings } from "../device-preferences";
import { dateLabel, money, isBookDate } from "../money";
import { Icon } from "../ui";
import { balances, delta, net, type Row, type Summary } from "./model";
import type { Preferences } from "./preferences";
import { percent } from "./reports";

@Component({
  selector: "nx-overview",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButtonModule,
    MatCardModule,
    MatExpansionModule,
    MatProgressBarModule,
    Icon,
  ],
  templateUrl: "./overview.component.html",
  styleUrls: ["./shared.scss", "./overview.component.scss"],
})
export class OverviewComponent {
  readonly summary = input.required<Summary>();
  readonly previous = input<Summary | null>(null);
  readonly options = input.required<Preferences>();
  readonly rows = input.required<Row[]>();
  readonly pending = input.required<number>();
  readonly backup = input<string | null>();
  readonly writable = input(true);
  readonly open = output<Row>();
  readonly action = output<string>();
  readonly metric = output<"all" | "income" | "outgoing">();
  readonly day = output<string>();
  readonly category = output<string>();
  readonly device = inject(DeviceSettings);
  readonly privateMode = computed(() => this.device.value().privacy);
  readonly closing = computed(
    () => BigInt(this.summary().opening) + net(this.summary().total),
  );
  readonly chart = computed(() => balances(this.summary()));
  readonly path = computed(() =>
    this.chart()
      .map((p) => p.x + "," + p.y)
      .join(" "),
  );
  readonly latest = computed(() =>
    this.rows()
      .filter((row) => !row.voided)
      .slice(0, 5),
  );
  readonly backupDate = computed(() => {
    const iso = this.backup()?.slice(0, 10);
    return iso && isBookDate(iso) ? dateLabel(iso) : "Sin fecha";
  });
  readonly categories = computed(() => {
    const s = this.summary();
    const base = BigInt(s.total.outgoing);
    return Object.entries(s.categories)
      .filter(([, m]) => BigInt(m.outgoing) > 0n)
      .sort((a, b) => Number(BigInt(b[1].outgoing) - BigInt(a[1].outgoing)))
      .slice(0, 5)
      .map(([name, m]) => ({
        name,
        value: m.outgoing,
        share: base ? Number((BigInt(m.outgoing) * 1000n) / base) / 10 : 0,
        ratio: percent(m.outgoing, s.total.outgoing),
      }));
  });
  readonly date = dateLabel;
  readonly delta = delta;
  readonly net = net;
  money(value: string | bigint) {
    return this.privateMode() ? "••••" : money(value);
  }
}
