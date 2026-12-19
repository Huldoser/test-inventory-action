import { crc32, inflateRawSync } from 'node:zlib';

/** Maximum compressed or uncompressed artifact size (16 MiB) accepted in comment mode. */
export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 1_000;

/**
 * Extracts one exact file entry from an in-memory ZIP archive via its Central Directory, supporting Store (method 0)
 * and Deflate (method 8) with strict size caps and CRC-32 verification. Returns `null` when the entry is absent.
 */
export function extractZipEntry(zip: Uint8Array, entryName: string, maxBytes = MAX_ARTIFACT_BYTES): Buffer | null {
  if (zip.byteLength > maxBytes) throw new Error(`Artifact archive exceeds ${maxBytes} bytes.`);
  const view = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  const minEocd = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let offset = view.byteLength - 22; offset >= minEocd; offset--) {
    if (view.readUInt32LE(offset) === 0x06054b50 && offset + 22 + view.readUInt16LE(offset + 20) === view.byteLength) {
      eocd = offset;
      break;
    }
  }
  if (eocd === -1) throw new Error('Artifact archive is not a valid ZIP file.');

  const entryCount = view.readUInt16LE(eocd + 10);
  const cdSize = view.readUInt32LE(eocd + 12);
  const cdOffset = view.readUInt32LE(eocd + 16);
  if (entryCount > MAX_ZIP_ENTRIES || cdOffset + cdSize > eocd) {
    throw new Error('Artifact archive has an invalid ZIP central directory.');
  }

  let pos = cdOffset;
  for (let index = 0; index < entryCount; index++) {
    if (pos + 46 > eocd || view.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('Artifact archive has a truncated ZIP central directory entry.');
    }
    const flags = view.readUInt16LE(pos + 8);
    const method = view.readUInt16LE(pos + 10);
    const expectedCrc = view.readUInt32LE(pos + 16);
    const compressedSize = view.readUInt32LE(pos + 20);
    const uncompressedSize = view.readUInt32LE(pos + 24);
    const nameLength = view.readUInt16LE(pos + 28);
    const extraLength = view.readUInt16LE(pos + 30);
    const commentLength = view.readUInt16LE(pos + 32);
    const localOffset = view.readUInt32LE(pos + 42);
    const nextPos = pos + 46 + nameLength + extraLength + commentLength;
    if (nextPos > eocd) {
      throw new Error('Artifact archive has a truncated ZIP central directory entry.');
    }
    const name = view.subarray(pos + 46, pos + 46 + nameLength).toString('utf8');
    pos = nextPos;
    if (name !== entryName) continue;
    if ((flags & 1) !== 0) throw new Error(`ZIP entry ${entryName} is encrypted.`);
    if (compressedSize > maxBytes || uncompressedSize > maxBytes) {
      throw new Error(`ZIP entry ${entryName} exceeds ${maxBytes} bytes.`);
    }
    if (localOffset + 30 > cdOffset || view.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`ZIP entry ${entryName} has an invalid local header.`);
    }
    const dataStart = localOffset + 30 + view.readUInt16LE(localOffset + 26) + view.readUInt16LE(localOffset + 28);
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new Error(`ZIP entry ${entryName} extends past its ZIP bounds.`);
    }
    const slice = view.subarray(dataStart, dataEnd);
    let raw: Buffer;
    if (method === 0) raw = Buffer.from(slice);
    else if (method === 8) raw = inflateRawSync(slice, { maxOutputLength: maxBytes });
    else throw new Error(`ZIP entry ${entryName} uses unsupported compression method ${method}.`);
    if (raw.byteLength !== uncompressedSize || crc32(raw) !== expectedCrc) {
      throw new Error(`ZIP entry ${entryName} failed size or CRC-32 verification.`);
    }
    return raw;
  }
  return null;
}
