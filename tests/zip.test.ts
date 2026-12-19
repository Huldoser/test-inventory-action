import { crc32, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractZipEntry } from '../src/zip.ts';

export interface ZipEntrySpec {
  name: string;
  data: Buffer | string;
  method?: number;
  flags?: number;
  dataDescriptor?: boolean;
  overrideUncompressedSize?: number;
  overrideCompressedSize?: number;
  overrideCrc?: number;
  overrideLocalOffset?: number;
}

/** Builds a valid in-memory ZIP archive for unit tests, supporting Store, Deflate, Data Descriptors and comments. */
export function buildTestZip(entries: readonly ZipEntrySpec[], archiveComment = ''): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const method = entry.method ?? 8;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const entryCrc = entry.overrideCrc ?? crc32(raw);
    const compressedSize = entry.overrideCompressedSize ?? payload.byteLength;
    const uncompressedSize = entry.overrideUncompressedSize ?? raw.byteLength;
    const flags = (entry.flags ?? 0) | (entry.dataDescriptor ? 0x08 : 0);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const localOffset = entry.overrideLocalOffset ?? offset;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(entry.dataDescriptor ? 0 : entryCrc, 14);
    localHeader.writeUInt32LE(entry.dataDescriptor ? 0 : compressedSize, 18);
    localHeader.writeUInt32LE(entry.dataDescriptor ? 0 : uncompressedSize, 22);
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);

    const descriptor = Buffer.alloc(entry.dataDescriptor ? 16 : 0);
    if (entry.dataDescriptor) {
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(entryCrc, 4);
      descriptor.writeUInt32LE(compressedSize, 8);
      descriptor.writeUInt32LE(uncompressedSize, 12);
    }

    localParts.push(localHeader, nameBytes, payload, descriptor);
    offset += 30 + nameBytes.byteLength + payload.byteLength + descriptor.byteLength;

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(flags, 8);
    cdHeader.writeUInt16LE(method, 10);
    cdHeader.writeUInt32LE(entryCrc, 16);
    cdHeader.writeUInt32LE(compressedSize, 20);
    cdHeader.writeUInt32LE(uncompressedSize, 24);
    cdHeader.writeUInt16LE(nameBytes.byteLength, 28);
    cdHeader.writeUInt32LE(localOffset, 42);
    cdParts.push(cdHeader, nameBytes);
  }

  const cdBuffer = Buffer.concat(cdParts);
  const commentBytes = Buffer.from(archiveComment, 'utf8');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(commentBytes.byteLength, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd, commentBytes]);
}

describe('extractZipEntry', () => {
  it('extracts Deflate and Store entries, handles streaming data descriptors and archive comments, and returns null when absent', () => {
    const reportJson = JSON.stringify({ repository: 'trading-desk/strategy-engine', number: 42 });
    const deflated = buildTestZip(
      [
        { name: 'test-inventory.sarif', data: '{"version":"2.1.0"}', method: 8 },
        { name: 'report.json', data: reportJson, method: 8, dataDescriptor: true },
      ],
      'uploaded by trading-desk ci',
    );
    expect(extractZipEntry(deflated, 'report.json')?.toString('utf8')).toBe(reportJson);
    expect(extractZipEntry(deflated, 'missing.json')).toBeNull();

    const stored = buildTestZip([{ name: 'report.json', data: reportJson, method: 0 }]);
    expect(extractZipEntry(stored, 'report.json', 4_096)?.toString('utf8')).toBe(reportJson);
  });

  it('rejects oversized archives, lying-header zip bombs, corrupt headers, encryption and unsupported methods', () => {
    const valid = buildTestZip([{ name: 'report.json', data: '{"ok":true}' }]);
    expect(() => extractZipEntry(valid, 'report.json', 10)).toThrow('exceeds 10 bytes');
    expect(() => extractZipEntry(Buffer.from('not a zip archive'), 'report.json')).toThrow('not a valid ZIP file');

    // Corrupt EOCD central directory bounds.
    const badEocd = Buffer.from(valid);
    badEocd.writeUInt32LE(badEocd.byteLength, badEocd.byteLength - 6);
    expect(() => extractZipEntry(badEocd, 'report.json')).toThrow('invalid ZIP central directory');

    const tooManyEntries = Buffer.from(valid);
    tooManyEntries.writeUInt16LE(1_001, tooManyEntries.byteLength - 12);
    expect(() => extractZipEntry(tooManyEntries, 'report.json')).toThrow('invalid ZIP central directory');

    // Corrupt Central Directory signature and truncated entry name length.
    const cdOffset = valid.readUInt32LE(valid.byteLength - 6);
    const badCdSig = Buffer.from(valid);
    badCdSig.writeUInt32LE(0xdeadbeef, cdOffset);
    expect(() => extractZipEntry(badCdSig, 'report.json')).toThrow('truncated ZIP central directory entry');

    const truncatedName = Buffer.from(valid);
    truncatedName.writeUInt16LE(500, cdOffset + 28);
    expect(() => extractZipEntry(truncatedName, 'report.json')).toThrow('truncated ZIP central directory entry');

    // Encrypted entry (bit 0).
    const encrypted = buildTestZip([{ name: 'report.json', data: '{}', flags: 1 }]);
    expect(() => extractZipEntry(encrypted, 'report.json')).toThrow('encrypted');

    // Declared uncompressed size exceeds cap.
    const oversizedHeader = buildTestZip([{ name: 'report.json', data: '{}', overrideUncompressedSize: 2_048 }]);
    expect(() => extractZipEntry(oversizedHeader, 'report.json', 1_024)).toThrow('exceeds 1024 bytes');

    // Lying header where actual deflate output exceeds maxBytes (true zip bomb).
    const bombPayload = '0'.repeat(4_096);
    const lyingBomb = buildTestZip([{ name: 'report.json', data: bombPayload, overrideUncompressedSize: 32 }]);
    expect(() => extractZipEntry(lyingBomb, 'report.json', 512)).toThrow();

    // Invalid local header offset and signature, and data extending past central directory.
    const badLocalOffset = buildTestZip([{ name: 'report.json', data: '{}', overrideLocalOffset: 99_999 }]);
    expect(() => extractZipEntry(badLocalOffset, 'report.json')).toThrow('invalid local header');

    const badLocalSig = Buffer.from(valid);
    badLocalSig.writeUInt32LE(0xdeadbeef, 0);
    expect(() => extractZipEntry(badLocalSig, 'report.json')).toThrow('invalid local header');

    const pastBounds = buildTestZip([{ name: 'report.json', data: '{}', overrideCompressedSize: 400 }]);
    expect(() => extractZipEntry(pastBounds, 'report.json')).toThrow('extends past its ZIP bounds');

    // Unsupported compression method (e.g. BZIP2 = 12).
    const bzip2 = buildTestZip([{ name: 'report.json', data: '{}', method: 12 }]);
    expect(() => extractZipEntry(bzip2, 'report.json')).toThrow('unsupported compression method 12');

    // CRC-32 mismatch and uncompressed size mismatch.
    const badCrc = buildTestZip([{ name: 'report.json', data: '{"orders":1}', overrideCrc: 0x12345678 }]);
    expect(() => extractZipEntry(badCrc, 'report.json')).toThrow('failed size or CRC-32 verification');

    const badSize = buildTestZip([{ name: 'report.json', data: '{"orders":1}', overrideUncompressedSize: 99 }]);
    expect(() => extractZipEntry(badSize, 'report.json')).toThrow('failed size or CRC-32 verification');
  });
});
