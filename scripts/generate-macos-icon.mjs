import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

if (process.platform !== "darwin") {
  throw new Error("La generación de icon.icns requiere macOS (sips/iconutil).");
}

const root = fileURLToPath(new URL("../", import.meta.url));
const source = `${root}public/mark.svg`;
const iconPng = `${root}src-tauri/icons/icon-1024.png`;
const iconset = `${root}src-tauri/icons/icon.iconset`;
const icns = `${root}src-tauri/icons/icon.icns`;
const svg = await readFile(source, "utf8");

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 1024 },
    deviceScaleFactor: 1,
  });
  await page.setContent(
    `<style>html,body{margin:0;width:1024px;height:1024px;background:transparent}svg{display:block;width:1024px;height:1024px}</style>${svg}`,
  );
  await page.screenshot({ path: iconPng, omitBackground: true });
} finally {
  await browser.close();
}

await rm(iconset, { recursive: true, force: true });
await mkdir(iconset, { recursive: true });
const sizes = [
  [16, "icon_16x16.png"],
  [32, "icon_16x16@2x.png"],
  [32, "icon_32x32.png"],
  [64, "icon_32x32@2x.png"],
  [128, "icon_128x128.png"],
  [256, "icon_128x128@2x.png"],
  [256, "icon_256x256.png"],
  [512, "icon_256x256@2x.png"],
  [512, "icon_512x512.png"],
  [1024, "icon_512x512@2x.png"],
];
for (const [size, name] of sizes) {
  execFileSync(
    "sips",
    ["-z", String(size), String(size), iconPng, "--out", `${iconset}/${name}`],
    { stdio: "ignore" },
  );
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", icns], {
  stdio: "inherit",
});
await rm(iconset, { recursive: true, force: true });
console.log(`Icono macOS generado: ${icns}`);
