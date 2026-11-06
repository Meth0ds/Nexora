import { mkdirSync, writeFileSync } from "node:fs";
const stream = "BT /F1 18 Tf 50 770 Td (Nexora - prueba de impresion) Tj ET";
const objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
];
let data = "%PDF-1.4\n";
const offsets = [0];
objects.forEach((o, i) => {
  offsets.push(Buffer.byteLength(data));
  data += `${i + 1} 0 obj\n${o}\nendobj\n`;
});
const start = Buffer.byteLength(data);
data +=
  `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
  offsets
    .slice(1)
    .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
    .join("") +
  `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
mkdirSync("tests/fixtures", { recursive: true });
writeFileSync("tests/fixtures/sample.pdf", data);
