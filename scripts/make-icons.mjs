// Rebuild the Windows icon from the Mac artwork. The ICNS includes PNGs
// for retina and standard displays. Store one PNG per size in the ICO.
import { readFileSync, writeFileSync } from "node:fs";

const source = readFileSync(new URL("../build/hliddal.icns", import.meta.url));
const images = new Map();
for (let offset = 8; offset < source.length;) {
	const length = source.readUInt32BE(offset + 4);
	if (length < 8 || offset + length > source.length) throw Error("Invalid ICNS entry");
	const bytes = source.subarray(offset + 8, offset + length);
	if (bytes.toString("ascii", 1, 4) === "PNG") {
		const width = bytes.readUInt32BE(16);
		if (width <= 256) images.set(width, bytes);
	}
	offset += length;
}
if (!images.has(256)) throw Error("Windows requires a 256px icon");
const header = Buffer.alloc(6 + images.size * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.size, 4);
let cursor = 6;
let offset = header.length;
for (const [size, bytes] of images) {
	header[cursor] = header[cursor + 1] = size % 256;
	header.writeUInt16LE(1, cursor + 4);
	header.writeUInt16LE(32, cursor + 6);
	header.writeUInt32LE(bytes.length, cursor + 8);
	header.writeUInt32LE(offset, cursor + 12);
	cursor += 16;
	offset += bytes.length;
}
writeFileSync(new URL("../build/hliddal.ico", import.meta.url), Buffer.concat([header, ...images.values()]));
