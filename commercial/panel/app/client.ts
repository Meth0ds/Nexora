import { control } from "./transport";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

type Policy = { hours: number; manual: boolean };
export type License = {
  id: string;
  customer: string;
  revision: number;
  seats: number;
  target_seats: number | null;
  state: string;
  expires_at: string | null;
  manual: boolean;
  offline_hours: number;
  used: number;
  pending: number;
  matches: number;
};
export type Device = {
  id: string;
  alias: string;
  platform: string;
  state: string;
  last_seen: string;
  pending_until?: string;
  held_until: string | null;
  reserved: boolean;
};
export type Summary = {
  role: string;
  key_setup?: { ready: boolean; window_open: boolean };
  health: { waiting: number; oldest: string | null };
  environment: string;
  stats: { total: number; active: number; pending: number; expiring: number };
  licenses: License[];
  detail?: {
    license: License;
    devices: Device[];
    more: boolean;
    events: {
      id: string;
      actor: string;
      action: string;
      reason: string;
      occurred_at: string;
      details: {
        before?: { seats: number } & Partial<Policy>;
        hours?: number;
        manual?: boolean;
        cancelled?: number;
        seats?: number;
        binding?: string;
        expires?: string;
        effectiveAt?: string;
      };
    }[];
  };
};
const errors: Record<string, string> = {
  enrollment_required: "Primero registra una llave de acceso.",
  forbidden: "Esta acción requiere permisos adicionales.",
  capacity: "No quedan plazas libres.",
  key_changed:
    "La lista de llaves ha cambiado. Necesitas otra llave para confirmar la retirada.",
  key_limit: "Ya tienes cinco llaves registradas.",
  stale: "La ficha ha cambiado. Cierra y actualiza antes de continuar.",
  select_devices: "Selecciona los equipos que deben retirarse.",
  invalid: "Revisa los datos y la fecha de vencimiento.",
  binding_changed: "El equipo ha cambiado. Actualiza la ficha.",
};
export const date = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("es-ES", {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
export type Operator = {
  subject: string;
  role: "owner" | "manager" | "support" | "auditor";
  enabled: boolean;
  revision: number;
  enrolled: boolean;
  keys: number;
  otp_until: string | null;
  key_until: string | null;
  last_login: string | null;
};
export type Receipt = {
  op: string;
  created_at: string;
  id: string | null;
  revision: number;
};
export type Responses = {
  receipts: { items: Receipt[] };
  monitoring: {
    service: {
      checked_at: string;
      backup_at: string | null;
      local_backup?: {
        started_at?: string | null;
        completed_at: string | null;
        unavailable: boolean;
      };
      queued: number;
      oldest: string | null;
      stalled: number;
      expiring: number;
      signing_directory?: { revision: number; expires_at: string };
    };
    alerts: string[];
    recent: { failures: number; attempts: number };
    more: boolean;
    stats: {
      platform: string;
      attempts: number;
      failures: number;
      status_failures: number;
      p95: number | null;
    }[];
    incidents: {
      id: string;
      license_id: string;
      binding: string;
      alias: string;
      platform: string;
      version: string | null;
      started_at: string;
      kind: string;
      result: string;
    }[];
  };
  operators: { items: Operator[]; more: boolean };
  keys: { ref: string; created_at: string }[];
  prepare: { id: string; options: unknown };
  dashboard: Summary;
  access: {
    all: boolean;
    events: {
      id: string;
      action: string;
      subject: string;
      operator_change?: {
        target: string;
        reason: string;
        before: Pick<Operator, "role" | "enabled"> | null;
        after: Pick<Operator, "role" | "enabled">;
      } | null;
      occurred_at: string;
    }[];
    more: boolean;
  };
  change: {
    id: string;
    revision: number;
    invitation?: string;
    registration?: Responses["prepare"];
  };
};
export async function rpc<A extends keyof Responses>(
  action: A,
  body: unknown,
  signal?: AbortSignal,
): Promise<Responses[A]> {
  return control<Responses[A]>(action, body, errors, signal);
}
export async function approve(command: Record<string, unknown>) {
  checkWebAuthn();
  return signCommand(command, await rpc("prepare", command));
}
function checkWebAuthn() {
  if (!browserSupportsWebAuthn())
    throw Error(
      "Abre el panel en Safari, Chrome, Edge o Firefox actualizado para usar tu llave.",
    );
}
export async function signCommand(
  command: Record<string, unknown>,
  { id, options }: Responses["prepare"],
) {
  checkWebAuthn();
  const enroll = command.kind === "enroll" || command.kind === "enrollBackup";
  let credential;
  try {
    credential = enroll
      ? await startRegistration({
          optionsJSON: options as PublicKeyCredentialCreationOptionsJSON,
        })
      : await startAuthentication({
          optionsJSON: options as PublicKeyCredentialRequestOptionsJSON,
        });
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotAllowedError")
      throw Error(
        "La confirmación se canceló o caducó. Vuelve a usar tu llave cuando estés listo.",
      );
    if (error instanceof WebAuthnError || error instanceof DOMException)
      throw Error(
        "No se completó la verificación. Comprueba tu llave o Touch ID. Si estás en el navegador integrado, prueba en un navegador de escritorio.",
      );
    throw error;
  }
  return rpc("change", {
    command,
    proof: { id, response: credential },
  });
}
