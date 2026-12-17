import { spawn } from "node:child_process";
import { once } from "node:events";
import { isAbsolute } from "node:path";

export function macSignMessage(program, handle) {
  if (process.platform !== "darwin" || !isAbsolute(program) || !isAbsolute(handle))
    throw Error("Secure Enclave signer needs absolute paths on macOS");
  return async (message) => {
    if (message.length > 4096) throw Error("Signing message exceeds limit");
    const child = spawn(program, ["sign", handle], {
      env: {},
      signal: AbortSignal.timeout(10000),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const done = once(child, "close");
    child.stdin.on("error", () => {});
    child.stdin.end(message);
    const [exit, signature] = await Promise.all([
      done,
      (async () => {
        const chunks = [];
        for await (const chunk of child.stdout) chunks.push(chunk);
        return Buffer.concat(chunks);
      })(),
    ]);
    if (exit[0] !== 0 || signature.length < 8 || signature.length > 72)
      throw Error("Secure Enclave signing failed");
    return signature;
  };
}
