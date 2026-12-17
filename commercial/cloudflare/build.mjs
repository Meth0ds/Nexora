import { createRequire } from "node:module";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
const { build } = createRequire(
  new URL("../panel/package.json", import.meta.url),
)("esbuild");
await mkdir("public", { recursive: true });
await build({
  absWorkingDir: new URL("../panel/", import.meta.url).pathname,
  stdin: {
    contents: `
 import React from "react";
 import {createRoot} from "react-dom/client";
 import Access from "./app/access";
 const root=createRoot(document.getElementById("panel"));
 fetch("/identity",{cache:"no-store",redirect:"error"}).then(response=>{
 if(!response.ok)throw Error();
 return response.json();
 }).then(user=>{
 root.render(<Access name={user.email} subject={user.subject}/>);
 }).catch(()=>root.render(<main className="gate"><h1>Acceso no disponible</h1><p>Comprueba tu sesión de Cloudflare Access y vuelve a entrar.</p><a href="/">Reintentar</a></main>));
 `,
    resolveDir: new URL("../panel/", import.meta.url).pathname,
    loader: "tsx",
  },
  bundle: true,
  jsx: "automatic",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: new URL("public/panel.js", import.meta.url).pathname,
});
await copyFile("../panel/app/globals.css", "public/panel.css");
await writeFile(
  "public/index.html",
  `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nexora · Licencias</title><link rel="stylesheet" href="/panel.css"><script defer src="/panel.js"></script></head><body><div id="panel"><main class="gate">Comprobando identidad…</main></div></body></html>`,
);
