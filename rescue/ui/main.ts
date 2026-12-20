import {
  ChangeDetectionStrategy,
  Component,
  computed,
  CSP_NONCE,
  signal,
} from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { MatButtonModule } from "@angular/material/button";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatInputModule } from "@angular/material/input";
import { MatProgressBarModule } from "@angular/material/progress-bar";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatRippleModule } from "@angular/material/core";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../../src/ui";

interface Entry {
  path: string;
  label: string;
  origin: string;
  modified: number;
  bytes: number;
}
interface Inventory {
  entries: Entry[];
  skipped: number;
}
interface Report {
  encrypted: boolean;
  hash: string;
  movements: number | null;
  active?: number | null;
  latest?: string | null;
  last: string | null;
  schema: number | null;
}
const dates = new Intl.DateTimeFormat("es-ES", {
  dateStyle: "medium",
  timeStyle: "short",
});
const numbers = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });

@Component({
  selector: "nx-rescue",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Icon,
    MatButtonModule,
    MatExpansionModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressBarModule,
    MatRippleModule,
  ],
  templateUrl: "./rescue.html",
  styleUrl: "./rescue.scss",
})
class Rescue {
  readonly entries = signal<Entry[]>([]);
  readonly skipped = signal(false);
  readonly query = signal("");
  readonly current = signal<Entry | null>(null);
  readonly report = signal<Report | null>(null);
  readonly saved = signal<string | null>(null);
  readonly status = signal("");
  readonly error = signal("");
  readonly busy = computed(() => !!this.status());
  readonly visible = computed(() => {
    const q = this.query().toLocaleLowerCase().trim();
    return this.entries().filter((e) =>
      [e.label, e.path, e.origin, this.when(e)]
        .join(" ")
        .toLocaleLowerCase()
        .includes(q),
    );
  });
  constructor() {
    void this.refresh();
  }
  file(e: Entry) {
    return e.path.split(/[\\/]/).pop();
  }
  when(e: Entry) {
    return e.modified ? dates.format(e.modified * 1000) : "Fecha desconocida";
  }
  size(e: Entry) {
    return e.bytes >= 1048576
      ? numbers.format(e.bytes / 1048576) + " MB"
      : numbers.format(Math.ceil(e.bytes / 1024)) + " KB";
  }
  last(value: string | null) {
    return value ? value.split("-").reverse().join("/") : "Sin movimientos";
  }
  count(n: number | null) {
    return numbers.format(n ?? 0);
  }
  select(e: Entry | null) {
    this.current.set(e);
    this.report.set(null);
    this.saved.set(null);
    this.error.set("");
  }
  private async run(label: string, fn: () => Promise<void>) {
    if (this.busy()) return;
    this.status.set(label);
    this.error.set("");
    try {
      await fn();
    } catch (error) {
      this.error.set(String(error));
    } finally {
      this.status.set("");
    }
  }
  refresh() {
    return this.run("Buscando copias…", async () => {
      const data = await invoke<Inventory>("inventory");
      this.entries.set(data.entries);
      this.query.set("");
      this.skipped.set(!!data.skipped);
      this.select(data.entries[0] ?? null);
    });
  }
  pick() {
    return this.run("Selecciona una copia…", async () => {
      const entry = await invoke<Entry | null>("browse");
      if (!entry) return;
      this.entries.update((list) => [
        entry,
        ...list.filter((e) => e.path !== entry.path),
      ]);
      this.query.set("");
      this.select(entry);
    });
  }
  review(e: Entry) {
    return this.run("Comprobando el archivo…", async () => {
      this.select(e);
      this.report.set(await invoke<Report>("review", { path: e.path }));
    });
  }
  save(e: Entry, r: Report) {
    return this.run(
      "Elige la carpeta de destino. Después se comprobará la copia…",
      async () => {
        this.saved.set(
          await invoke<string | null>("save", { path: e.path, hash: r.hash }),
        );
      },
    );
  }
  reveal() {
    return this.run("Abriendo carpeta…", () => invoke<void>("reveal"));
  }
}
const system = matchMedia("(prefers-color-scheme: dark)");
system.addEventListener("change", () => {
  const root = document.documentElement;
  if (root.dataset.themePreference === "system")
    root.dataset.theme = system.matches ? "dark" : "light";
});
void bootstrapApplication(Rescue, {
  providers: [
    {
      provide: CSP_NONCE,
      useValue:
        document.querySelector<HTMLStyleElement>("#nexora-csp-anchor")?.nonce ||
        null,
    },
  ],
}).catch(() => {
  document.querySelector("nx-rescue")!.textContent =
    "No se pudo iniciar Rescate. Vuelve a abrir la aplicación.";
});
