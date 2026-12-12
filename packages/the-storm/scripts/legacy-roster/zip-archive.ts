import { inflateRawSync } from "node:zlib";

/**
 * Reads selected members of a local ZIP (including ZIP64) through its central
 * directory, so a multi-gigabyte world archive is never loaded or extracted
 * whole. Only stored and deflated members are supported; anything else fails.
 */

type ZipMember = {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
};

const EOCD = 0x06_05_4b_50;
const ZIP64_LOCATOR = 0x07_06_4b_50;
const ZIP64_EOCD = 0x06_06_4b_50;
const CENTRAL = 0x02_01_4b_50;
const LOCAL = 0x04_03_4b_50;
const MAX_U32 = 0xff_ff_ff_ff;
const MAX_U16 = 0xff_ff;
const EOCD_SIZE = 22;
const MAX_COMMENT = 0xff_ff;

async function bytes(
  path: string,
  start: number,
  end: number,
): Promise<DataView> {
  const buffer = await Bun.file(path).slice(start, end).arrayBuffer();
  if (buffer.byteLength !== end - start) {
    throw new Error(`${path}: short read at ${String(start)}-${String(end)}`);
  }
  return new DataView(buffer);
}

function u64(view: DataView, offset: number): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("ZIP64 value exceeds the safe integer range");
  }
  return Number(value);
}

type Directory = { offset: number; size: number; entries: number };

async function directory(path: string): Promise<Directory> {
  const size = Bun.file(path).size;
  const tailStart = Math.max(0, size - EOCD_SIZE - MAX_COMMENT);
  const tail = await bytes(path, tailStart, size);
  let at = -1;
  for (let index = tail.byteLength - EOCD_SIZE; index >= 0; index--) {
    if (tail.getUint32(index, true) === EOCD) {
      at = index;
      break;
    }
  }
  if (at < 0) {
    throw new Error(`${path}: no ZIP end-of-central-directory record`);
  }
  const entries = tail.getUint16(at + 10, true);
  const cdSize = tail.getUint32(at + 12, true);
  const cdOffset = tail.getUint32(at + 16, true);
  if (entries !== MAX_U16 && cdSize !== MAX_U32 && cdOffset !== MAX_U32) {
    return { offset: cdOffset, size: cdSize, entries };
  }
  const locatorAt = at - 20;
  if (locatorAt < 0 || tail.getUint32(locatorAt, true) !== ZIP64_LOCATOR) {
    throw new Error(`${path}: ZIP64 sizes without a ZIP64 locator`);
  }
  const zip64At = u64(tail, locatorAt + 8);
  const record = await bytes(path, zip64At, zip64At + 56);
  if (record.getUint32(0, true) !== ZIP64_EOCD) {
    throw new Error(`${path}: missing ZIP64 end-of-central-directory record`);
  }
  return {
    entries: u64(record, 32),
    size: u64(record, 40),
    offset: u64(record, 48),
  };
}

function zip64Extra(
  view: DataView,
  start: number,
  length: number,
  wanted: { uncompressed: boolean; compressed: boolean; offset: boolean },
): { size?: number; compressed?: number; offset?: number } {
  let at = start;
  while (at + 4 <= start + length) {
    const id = view.getUint16(at, true);
    const fieldLength = view.getUint16(at + 2, true);
    if (id === 0x00_01) {
      let field = at + 4;
      const result: { size?: number; compressed?: number; offset?: number } =
        {};
      if (wanted.uncompressed) {
        result.size = u64(view, field);
        field += 8;
      }
      if (wanted.compressed) {
        result.compressed = u64(view, field);
        field += 8;
      }
      if (wanted.offset) {
        result.offset = u64(view, field);
      }
      return result;
    }
    at += 4 + fieldLength;
  }
  throw new Error("ZIP64 member without a ZIP64 extra field");
}

/** Every member the central directory lists, in directory order. */
export async function members(path: string): Promise<ZipMember[]> {
  const found = await directory(path);
  const view = await bytes(path, found.offset, found.offset + found.size);
  const result: ZipMember[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let at = 0;
  for (let index = 0; index < found.entries; index++) {
    if (view.getUint32(at, true) !== CENTRAL) {
      throw new Error(
        `${path}: corrupt central directory entry ${String(index)}`,
      );
    }
    const method = view.getUint16(at + 10, true);
    const crc32 = view.getUint32(at + 16, true);
    const compressed32 = view.getUint32(at + 20, true);
    const size32 = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset32 = view.getUint32(at + 42, true);
    const name = decoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + at + 46, nameLength),
    );
    const wanted = {
      uncompressed: size32 === MAX_U32,
      compressed: compressed32 === MAX_U32,
      offset: offset32 === MAX_U32,
    };
    const extra =
      wanted.uncompressed || wanted.compressed || wanted.offset
        ? zip64Extra(view, at + 46 + nameLength, extraLength, wanted)
        : {};
    result.push({
      name,
      method,
      crc32,
      compressedSize: extra.compressed ?? compressed32,
      size: extra.size ?? size32,
      localHeaderOffset: extra.offset ?? offset32,
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return result;
}

/** One member's uncompressed bytes, verified against its size and CRC-32. */
export async function read(
  path: string,
  member: ZipMember,
): Promise<Uint8Array> {
  const header = await bytes(
    path,
    member.localHeaderOffset,
    member.localHeaderOffset + 30,
  );
  if (header.getUint32(0, true) !== LOCAL) {
    throw new Error(`${path}: ${member.name} has no local header`);
  }
  const dataStart =
    member.localHeaderOffset +
    30 +
    header.getUint16(26, true) +
    header.getUint16(28, true);
  const raw = new Uint8Array(
    await Bun.file(path)
      .slice(dataStart, dataStart + member.compressedSize)
      .arrayBuffer(),
  );
  let data: Uint8Array;
  if (member.method === 0) {
    data = raw;
  } else if (member.method === 8) {
    data = new Uint8Array(inflateRawSync(raw));
  } else {
    throw new Error(
      `${path}: ${member.name} uses unsupported method ${String(member.method)}`,
    );
  }
  if (
    data.byteLength !== member.size ||
    Bun.hash.crc32(data) !== member.crc32
  ) {
    throw new Error(`${path}: ${member.name} failed its size or CRC-32 check`);
  }
  return data;
}
