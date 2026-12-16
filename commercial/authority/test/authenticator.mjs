import jsQR from "jsqr";
import { PNG } from "pngjs";
import { URI } from "otpauth";
// Only used with the isolated test database and ephemeral keys.
export function testAuthenticator(image) {
  const { width, height, data } = PNG.sync.read(
    Buffer.from(image.split(",")[1], "base64"),
  );
  const qr = jsQR(new Uint8ClampedArray(data), width, height);
  if (!qr) throw Error("Unreadable enrollment QR");
  return URI.parse(qr.data);
}
