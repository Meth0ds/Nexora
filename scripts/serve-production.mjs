// Production-assets harness with the same nonce-based style policy as Tauri.
// Binds to loopback only and never opens a financial database.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { randomBytes, createHash } from "node:crypto";
const root = resolve("dist/browser");
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".woff": "font/woff",
  ".json": "application/json",
};
createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1:1422");
    const target = resolve(root, "." + decodeURIComponent(url.pathname));
    if (target !== root && !target.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const path = url.pathname === "/" ? resolve(root, "index.html") : target;
    let content = await readFile(path);
    if (extname(path) === ".html") {
      const nonce = randomBytes(24).toString("base64");
      // Tauri hashes the inline scripts in bundled HTML, including Angular's
      // critical-CSS loader. Authorize only those exact bundled script bytes.
      const hashes = [
        ...content
          .toString()
          .matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g),
      ]
        .filter((match) => match[1])
        .map(
          (match) =>
            "'sha256-" +
            createHash("sha256").update(match[1]).digest("base64") +
            "'",
        )
        .join(" ");
      content = Buffer.from(
        content.toString().replaceAll("<style", '<style nonce="' + nonce + '"'),
      );
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; script-src 'self' ${hashes}; style-src 'self' 'nonce-${nonce}'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:`,
      );
    }
    res.writeHead(200, {
      "Content-Type": types[extname(path)] ?? "application/octet-stream",
    });
    res.end(content);
  } catch {
    res.writeHead(404).end();
  }
}).listen(1422, "127.0.0.1", () =>
  console.log("Production CSP harness: http://127.0.0.1:1422"),
);
