// Small generated inputs, so no recorded file or screenshot is committed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** An RGB image: `color`, with a lighter block at the lower left. */
export function png(width, height, color) {
  return encodePng(width, height, (x, y) => {
    const light = x < width / 4 && y > height / 2 ? 50 : 0;
    return color.map((value) => Math.min(255, value + light));
  });
}

const BLOCK = 40;
/** The color of a `blocksPng` pixel: neighboring 40-pixel blocks differ, so a crop from the wrong place shows. */
const blockColor = (x, y) => {
  const [column, row] = [Math.floor(x / BLOCK), Math.floor(y / BLOCK)];
  return [40 + ((column * 67) % 180), 40 + ((row * 47) % 180), 40 + (((column + row) * 29) % 180)];
};
export const blocksPng = (width, height) => encodePng(width, height, blockColor);

/** What is wrong with `file` as the `crop` of a `blocksPng`, enlarged `scale` times; null when nothing is. */
export function cropProblem(file, crop, scale) {
  if (!existsSync(file)) return "no image was saved";
  const image = decodePng(readFileSync(file));
  if (image.width !== crop.width * scale || image.height !== crop.height * scale) return `the image is ${image.width}×${image.height}`;
  for (let y = BLOCK / 2; y < crop.height; y += BLOCK)
    for (let x = BLOCK / 2; x < crop.width; x += BLOCK) {
      const got = image.pixel(x * scale, y * scale);
      if (blockColor(crop.x + x, crop.y + y).some((value, index) => Math.abs(value - got[index]) > 12)) return "the image shows another part of the screenshot";
    }
  return null;
}

function encodePng(width, height, colorAt) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows.set(colorAt(x, y), y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Reads what image tools write: 8 or 16 bits, RGB or RGBA, not interlaced. */
function decodePng(data) {
  let header;
  const packed = [];
  for (let at = 8; at < data.length; at += data.readUInt32BE(at) + 12) {
    const body = data.subarray(at + 8, at + 8 + data.readUInt32BE(at));
    const type = data.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") header = body;
    if (type === "IDAT") packed.push(body);
  }
  const [width, height, bytes, channels] = [header.readUInt32BE(0), header.readUInt32BE(4), header[8] / 8, { 2: 3, 6: 4 }[header[9]]];
  if (channels === undefined || bytes < 1 || header[12] !== 0) throw new Error(`unsupported PNG: ${header.toString("hex")}`);
  const step = channels * bytes;
  const stride = width * step;
  const raw = inflateSync(Buffer.concat(packed));
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const left = i >= step ? out[y * stride + i - step] : 0;
      const up = y > 0 ? out[(y - 1) * stride + i] : 0;
      const corner = i >= step && y > 0 ? out[(y - 1) * stride + i - step] : 0;
      out[y * stride + i] = raw[y * (stride + 1) + 1 + i] + [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter];
    }
  }
  return { width, height, pixel: (x, y) => [0, 1, 2].map((channel) => out[y * stride + x * step + channel * bytes]) };
}

function paeth(left, up, corner) {
  const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

/** Over genui's 2 MB data limit: a few summary numbers and thousands of rows. */
export function bigReport() {
  const files = Array.from({ length: 26_000 }, (_, i) => ({
    path: `games/project-${i % 40}/target/release/deps/lib${i}.rlib`,
    sha256: String(i).padStart(64, "0"),
    kept: i % 7 === 0,
  }));
  return JSON.stringify({ metrics: { beforeGiB: 197.4, afterGiB: 180.2, keptFiles: 6824 }, files });
}

/** A registry checkout hsr accepts, holding the named skills. */
export function skillRegistry(dir, skills) {
  mkdirSync(path.join(dir, "bin"), { recursive: true });
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "hong-skill-registry", type: "module" }));
  writeFileSync(
    path.join(dir, "bin/hong-skills.js"),
    `const [command, skill, , kind] = process.argv.slice(2);
if (command === "usage-record") console.log(JSON.stringify({ ok: true, recorded: true, eventId: "event", skill, kind }));
else console.log(JSON.stringify({ usageOk: true, collection: { engine: "hsr-native", status: "ready" }, rows: [] }));
`,
  );
  for (const [name, { description, body }] of Object.entries(skills)) {
    mkdirSync(path.join(dir, "skills", name), { recursive: true });
    writeFileSync(path.join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
  }
}
