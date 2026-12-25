// Small generated inputs, so no recorded file or screenshot is committed.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32 } from "node:zlib";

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
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const light = x < width / 4 && y > height / 2 ? 50 : 0;
      rows.set(color.map((value) => Math.min(255, value + light)), y * (width * 3 + 1) + 1 + x * 3);
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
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
