import { createRequire } from "node:module";
import { mkdir, rm, copyFile, writeFile } from "node:fs/promises";
const { build } = createRequire(
  new URL("../panel/package.json", import.meta.url),
)("esbuild");
await mkdir("public", { recursive: true });
await rm("public/chunks", { recursive: true, force: true });
await build({
  absWorkingDir: new URL("../panel/", import.meta.url).pathname,
  entryPoints: { panel: "app/bootstrap.tsx" },
  format: "esm",
  splitting: true,
  chunkNames: "chunks/[hash]",
  bundle: true,
  loader: { ".svg": "text" },
  jsx: "automatic",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  outdir: new URL("public/", import.meta.url).pathname,
});
await copyFile("../panel/app/globals.css", "public/panel.css");
await writeFile(
  "public/index.html",
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nexora · Licencias</title><link rel="stylesheet" href="/panel.css"><script type="module" src="/panel.js"></script></head><body><div id="panel"><main class="gate">Comprobando identidad… <a href="/">Volver a cargar</a></main></div></body></html>`,
);
