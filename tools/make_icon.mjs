// Draws the app icon (a blue rounded square with a white calendar) with no image tools needed.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, crc32 } from "node:zlib";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri", "icons");
const S = 256;
const inRounded = (x, y, l, t, r, b, rad) => {
  if (x < l || x >= r || y < t || y >= b) return false;
  const cx = x < l + rad ? l + rad : x >= r - rad ? r - rad - 1 : x;
  const cy = y < t + rad ? t + rad : y >= b - rad ? b - rad - 1 : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= rad * rad;
};
const px = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  const row = y * (S * 4 + 1);
  px[row] = 0;
  for (let x = 0; x < S; x++) {
    let c = [0, 0, 0, 0];
    if (inRounded(x, y, 8, 8, 248, 248, 48)) c = [29, 95, 180, 255];
    if (inRounded(x, y, 56, 64, 200, 204, 14)) c = [255, 255, 255, 255];
    if (y >= 64 && y < 100 && inRounded(x, y, 56, 64, 200, 204, 14)) c = [199, 219, 245, 255];
    if ((x >= 84 && x < 100 || x >= 156 && x < 172) && y >= 46 && y < 84) c = [255, 255, 255, 255];
    for (const gy of [116, 148, 180]) for (const gx of [76, 116, 156]) {
      if (x >= gx && x < gx + 24 && y >= gy && y < gy + 18 && !(gy === 180 && gx === 156)) c = [29, 95, 180, 255];
    }
    px.set(c, row + 1 + x * 4);
  }
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(px, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
// a .ico file can simply wrap one PNG
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2); ico.writeUInt16LE(1, 4); ico.writeUInt16LE(1, 10); ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14); ico.writeUInt32LE(22, 18);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "icon.png"), png);
writeFileSync(join(out, "icon.ico"), Buffer.concat([ico, png]));
console.log(`Wrote icons, ${png.length} bytes`);
