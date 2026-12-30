// Dibuja el símbolo de Nexora y genera todos los iconos a partir de él.
// Uso: node scripts/generate-icons.mjs [ruta de Chromium]
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const icons = `${root}src-tauri/icons/`;
const INK = "#0b2a3c";
const AQUA = "#00cbb9";
const THREAD =
  "M21 90V28A14 14 0 0 1 48.99 27.37L51.01 72.63A14 14 0 0 0 79 72V38";

const symbol = (color) =>
  `<path d="${THREAD}" fill="none" stroke="${color}" stroke-width="17"/><circle cx="79" cy="19" r="11" fill="${AQUA}"/>`;
// "fill" es la parte del azulejo que ocupa el símbolo; "margin", el aire que
// macOS deja alrededor de sus iconos.
function tile(fill, margin = 0) {
  const inset = 50 - 50 * fill;
  const outer = 1 - margin * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g transform="translate(${margin * 100} ${margin * 100}) scale(${outer})"><rect width="100" height="100" rx="23" fill="${INK}"/><g transform="translate(${inset} ${inset}) scale(${fill})">${symbol("#fff")}</g></g></svg>`;
}
// En tamaños pequeños el símbolo ocupa más para que el trazo siga siendo legible.
const fillFor = (size) => (size <= 24 ? 0.8 : size <= 48 ? 0.72 : 0.64);

const browser = await chromium.launch(
  process.argv[2] ? { executablePath: process.argv[2] } : {},
);
const page = await browser.newPage({ deviceScaleFactor: 1 });
async function png(size, margin = 0) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${tile(fillFor(size), margin)}`,
  );
  return page.screenshot({ omitBackground: true });
}

function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(([size, data], index) => {
    const at = 6 + index * 16;
    header[at] = header[at + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map(([, data]) => data)]);
}

try {
  await writeFile(`${root}public/mark.svg`, tile(0.64) + "\n");
  // Sin azulejo, para superficies oscuras como el menú lateral.
  await writeFile(
    `${root}public/mark-light.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="8 4 88 90">${symbol("#fff")}</svg>\n`,
  );

  const app = await png(512);
  await writeFile(`${root}public/app-icon.png`, app);
  await writeFile(`${icons}icon.png`, app);
  for (const size of [32, 64, 128])
    await writeFile(`${icons}${size}x${size}.png`, await png(size));
  await writeFile(`${icons}128x128@2x.png`, await png(256));
  for (const size of [30, 44, 71, 89, 107, 142, 150, 284, 310])
    await writeFile(`${icons}Square${size}x${size}Logo.png`, await png(size));
  await writeFile(`${icons}StoreLogo.png`, await png(50));

  const windows = [];
  for (const size of [16, 24, 32, 48, 64, 256])
    windows.push([size, await png(size)]);
  await writeFile(`${icons}icon.ico`, ico(windows));

  await writeFile(`${icons}icon-1024.png`, await png(1024, 0.098));
  if (process.platform === "darwin") {
    const iconset = `${icons}icon.iconset`;
    await mkdir(iconset, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      await writeFile(
        `${iconset}/icon_${size}x${size}.png`,
        await png(size, 0.098),
      );
      await writeFile(
        `${iconset}/icon_${size}x${size}@2x.png`,
        await png(size * 2, 0.098),
      );
    }
    execFileSync("iconutil", [
      "-c",
      "icns",
      iconset,
      "-o",
      `${icons}icon.icns`,
    ]);
    await rm(iconset, { recursive: true });
  } else console.warn("icon.icns necesita macOS; no se ha regenerado.");
} finally {
  await browser.close();
}
