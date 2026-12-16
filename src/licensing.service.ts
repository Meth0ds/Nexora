import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from "@angular/core";
import { listen } from "@tauri-apps/api/event";
import { call, desktop } from "./api";

const STATUS_TIMEOUT_MS = 5_000;
const licenseDateFormat = new Intl.DateTimeFormat("es", {
  dateStyle: "long",
  timeStyle: "short",
});

function formattedDate(value: number | null | undefined) {
  return value ? licenseDateFormat.format(value * 1000) : "";
}

export interface LicenseStatus {
  required: boolean;
  commercial?: boolean;
  state:
    | "disabled"
    | "inactive"
    | "pending_approval"
    | "pending_seat"
    | "active"
    | "renew_soon"
    | "expired"
    | "license_expired"
    | "suspended"
    | "revoked"
    | "transferred"
    | "transfer_pending"
    | "clock"
    | "storage_error"
    | "validation_required"
    | "configuration";
  canWrite: boolean;
  device: string | null;
  licenseId: string | null;
  protection: "hardware" | "software" | null;
  expires: number | null;
  licenseExpiresAt?: number | null;
  reservedUntil?: number | null;
  seatUsage?: {
    total: number;
    occupied: number;
    target?: number | null;
    reductionAt?: number | null;
  } | null;
  canRefresh: boolean;
  transferAvailable: boolean;
}

@Injectable({ providedIn: "root" })
export class LicensingService {
  private readonly destroy = inject(DestroyRef);
  private readonly current = signal<LicenseStatus | null>(null);
  private readonly startup = signal<"checking" | "error" | null>(
    desktop ? "checking" : null,
  );
  readonly status = this.current.asReadonly();
  readonly startupCheck = this.startup.asReadonly();
  readonly licenseExpiry = computed(() => formattedDate(this.current()?.licenseExpiresAt));
  readonly offlineUntil = computed(() => formattedDate(this.current()?.expires));
  readonly reservedUntil = computed(() => formattedDate(this.current()?.reservedUntil));
  readonly reductionAt = computed(() => formattedDate(this.current()?.seatUsage?.reductionAt));
  readonly availableSeats = computed(() => {
    const seats = this.current()?.seatUsage;
    return seats ? Math.max(0, (seats.target ?? seats.total) - seats.occupied) : 0;
  });
  readonly activationPending = computed(() => {
    const state = this.current()?.state;
    return state === "pending_approval" || state === "pending_seat";
  });
  readonly readOnly = computed(() => {
    const status = this.current();
    return !!status?.required && !status.canWrite;
  });

  private revision = 0;

  constructor() {
    if (desktop) void this.connect();
  }

  private async connect() {
    let listening = false;
    let readBeforeListener = false;
    const first = this.load().then(() => {
      readBeforeListener = !listening;
    });
    try {
      const unlisten = await listen("nexora:license", () => void this.load());
      listening = true;
      if (this.destroy.destroyed) {
        unlisten();
        return;
      }
      this.destroy.onDestroy(unlisten);
    } catch {
      return;
    }
    await first;
    if (readBeforeListener && this.current() && !this.destroy.destroyed)
      await this.load();
  }

  async load() {
    const revision = ++this.revision;
    if (!this.current()) this.startup.set("checking");
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(reject, STATUS_TIMEOUT_MS);
      });
      const status = await Promise.race([
        call<LicenseStatus>("license_status"),
        deadline,
      ]);
      if (!status || typeof status.required !== "boolean" ||
          typeof status.canWrite !== "boolean")
        throw new Error("Estado de licencia incompleto");
      if (revision === this.revision && !this.destroy.destroyed) {
        this.current.set(status);
        this.startup.set(null);
      }
    } catch {
      if (revision === this.revision && !this.destroy.destroyed && !this.current())
        this.startup.set("error");
    } finally {
      clearTimeout(timeout);
    }
  }

  async run(action: "activate" | "refresh" | "deactivate", code?: string) {
    const revision = ++this.revision;
    try {
      const status = await call<LicenseStatus>(
        "license_" + action,
        code ? { code } : {},
      );
      if (revision === this.revision && !this.destroy.destroyed)
        this.current.set(status);
    } finally {
      if (!this.destroy.destroyed) await this.load();
    }
  }

  transferCode() {
    return call<string>("license_transfer_code");
  }
}
