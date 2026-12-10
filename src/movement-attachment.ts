export interface MovementAttachment {
  id: string;
  name: string;
  mime: "application/pdf" | "image/png" | "image/jpeg";
  size: number;
}

export const attachmentFormats = {
  "application/pdf": { label: "PDF", extensions: ["pdf"] },
  "image/png": { label: "PNG", extensions: ["png"] },
  "image/jpeg": { label: "JPEG", extensions: ["jpg", "jpeg"] },
};

const fileSize = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 });

export function attachmentSize(bytes: number) {
  if (bytes < 1000) return `${fileSize.format(bytes)} B`;
  if (bytes < 1_000_000) return `${fileSize.format(bytes / 1000)} KB`;
  return `${fileSize.format(bytes / 1_000_000)} MB`;
}
