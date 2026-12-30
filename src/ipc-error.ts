import { plainError } from "./plain-error";

export interface CommandFailure {
  code: string;
  message: string;
  committed?: boolean;
}

/** Normalize Tauri structured errors and the older string transport. */
export class IpcError extends Error {
  readonly code: string;
  readonly committed: boolean;
  constructor(value: unknown) {
    const detail = failure(value);
    super(detail.message);
    this.name = "IpcError";
    this.code = detail.code;
    this.committed = detail.committed ?? false;
  }
}

function failure(value: unknown): CommandFailure {
  if (value && typeof value === "object" && "message" in value) {
    const v = value as Partial<CommandFailure>;
    if (typeof v.code !== "string") return failure(v.message);
    return {
      message: String(v.message),
      code: typeof v.code === "string" ? v.code : "OPERATION_FAILED",
      committed: v.committed === true,
    };
  }
  const message = String(value).replace(/^Error: /, "");
  // Read legacy errors during a rolling frontend/backend upgrade.
  if (message.startsWith("NEXORA_WRITE_COMMITTED:"))
    return {
      code: "WRITE_COMMITTED",
      committed: true,
      message: message.slice(23),
    };
  return { code: "OPERATION_FAILED", message };
}
/** The failure as the user should read it. */
export function errorText(value: unknown): string {
  // Script errors keep their kind only in their name.
  return plainError(
    value instanceof Error &&
      /^(Type|Reference|Range|Syntax)Error$/.test(value.name)
      ? `${value.name}: ${value.message}`
      : failure(value).message,
  );
}
export function errorCode(value: unknown): string {
  return failure(value).code;
}
export function writeCommitted(value: unknown): boolean {
  const f = failure(value);
  return f.committed === true || f.code === "WRITE_COMMITTED";
}
