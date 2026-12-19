// Packs a creation as a standalone extension that Chrome can load without Tinker.
import { wrapJs } from './script.js';

export function extensionFiles(spec) {
  const script = { matches: spec.matches };
  const files = {};
  if (spec.css.trim()) { files['style.css'] = spec.css; script.css = ['style.css']; }
  if (spec.js.trim()) { files['content.js'] = wrapJs(spec.js); script.js = ['content.js']; }
  return {
    'manifest.json': JSON.stringify({
      manifest_version: 3, name: spec.name, version: '1.0.0', description: spec.description.slice(0, 132), content_scripts: [script],
    }, null, 2),
    ...files,
  };
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (bytes) => (bytes.reduce((c, b) => CRC[(c ^ b) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

// Minimal zip writer: files are stored without compression.
export function zip(files) {
  const enc = new TextEncoder();
  const u16 = (n) => [n & 255, (n >>> 8) & 255];
  const u32 = (n) => [...u16(n & 0xffff), ...u16(n >>> 16)];
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name);
    const data = enc.encode(text);
    const info = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc32(data)), ...u32(data.length), ...u32(data.length), ...u16(n.length), ...u16(0)];
    const local = Uint8Array.from([0x50, 0x4b, 3, 4, ...info, ...n]);
    central.push(Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(20), ...info, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...n]));
    parts.push(local, data);
    offset += local.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = Uint8Array.from([0x50, 0x4b, 5, 6, 0, 0, 0, 0, ...u16(central.length), ...u16(central.length), ...u32(size), ...u32(offset), 0, 0]);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
