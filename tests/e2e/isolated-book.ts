import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { test as base } from "@playwright/test";

export const test = base.extend<{ isolatedBridge: string }>({
  isolatedBridge: async ({}, use, info) => {
    const child = spawn(
      resolve(
        "src-tauri/target/debug/examples/dev_bridge" +
          (process.platform === "win32" ? ".exe" : ""),
      ),
      [],
      {
        windowsHide: true,
        env: {
          ...process.env,
          NEXORA_TEST_PORT: "0",
          NEXORA_TEST_DATA: info.outputPath("isolated-book"),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("El libro aislado no abrió en 25 segundos")),
          25000,
        );
        let output = "";
        child.once("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error("El puente terminó: " + code));
        });
        child.stdout.on("data", (data) => {
          output += String(data);
          const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
      });
      await use(url);
    } finally {
      child.kill();
    }
  },
});
