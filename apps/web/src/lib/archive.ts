/**
 * Archive listing (no extraction) for the preview dialog.
 *
 * TAR / TAR.GZ are parsed directly from the byte stream; ZIP / RAR / 7z share
 * a lazily imported libarchive WASM decoder (about 600 KB wasm), fetched only
 * when one of those formats is previewed.
 */

export type ArchiveErrorCode = "unsupported" | "corrupt" | "encrypted" | "tooLarge";

export class ArchiveError extends Error {
  constructor(public readonly code: ArchiveErrorCode) {
    super(code);
    this.name = "ArchiveError";
  }
}

export interface ArchiveEntry {
  path: string;
  name: string;
  depth: number;
  isDir: boolean;
  size: number | null;
  modified?: number;
}

export interface ArchiveListing {
  entries: ArchiveEntry[];
  fileCount: number;
  totalSize: number;
  truncated: boolean;
}

interface RawEntry {
  path: string;
  isDir: boolean;
  size: number | null;
  modified?: number;
}

const MAX_ENTRIES = 2000;
/** Decompressed TAR cap, to keep gzip bombs from exhausting memory. */
const MAX_TAR_BYTES = 100 * 1024 * 1024;
const utf8 = new TextDecoder();
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function normalizePath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== ".")
    .join("/");
}

function compareEntries(a: ArchiveEntry, b: ArchiveEntry): number {
  const as = a.path.split("/");
  const bs = b.path.split("/");
  const n = Math.min(as.length, bs.length);
  for (let i = 0; i < n; i++) {
    const c = collator.compare(as[i]!, bs[i]!);
    if (c !== 0) return c;
  }
  if (as.length !== bs.length) return as.length - bs.length;
  return Number(b.isDir) - Number(a.isDir);
}

function buildListing(raw: RawEntry[], truncated: boolean): ArchiveListing {
  const byPath = new Map<string, RawEntry>();
  let fileCount = 0;
  let totalSize = 0;

  for (const entry of raw) {
    if (entry.isDir) {
      if (!byPath.has(entry.path)) byPath.set(entry.path, entry);
      continue;
    }
    fileCount++;
    if (entry.size != null) totalSize += entry.size;

    // Synthesize missing parent folders so the tree is always navigable.
    const segments = entry.path.split("/");
    for (let i = 1; i < segments.length; i++) {
      const dirPath = segments.slice(0, i).join("/");
      if (!byPath.has(dirPath)) {
        byPath.set(dirPath, { path: dirPath, isDir: true, size: null });
      }
    }
    byPath.set(entry.path, entry);
  }

  const entries = [...byPath.values()].map((entry) => {
    const segments = entry.path.split("/");
    return { ...entry, name: segments[segments.length - 1]!, depth: segments.length - 1 };
  });
  entries.sort(compareEntries);

  if (entries.length > MAX_ENTRIES) {
    return { entries: entries.slice(0, MAX_ENTRIES), fileCount, totalSize, truncated: true };
  }
  return { entries, fileCount, totalSize, truncated };
}

function readString(data: Uint8Array, start: number, length: number): string {
  const slice = data.subarray(start, start + length);
  const end = slice.indexOf(0);
  return utf8.decode(end === -1 ? slice : slice.subarray(0, end)).trim();
}

function readNumber(data: Uint8Array, start: number, length: number): number {
  if (data[start]! & 0x80) {
    // GNU base-256 encoding.
    let value = 0;
    for (let i = 1; i < length; i++) value = value * 256 + data[start + i]!;
    return value;
  }
  const text = readString(data, start, length);
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  return Number.isFinite(value) ? value : 0;
}

function parsePaxPath(data: Uint8Array): string | undefined {
  let pos = 0;
  let path: string | undefined;
  while (pos < data.length) {
    let space = pos;
    while (space < data.length && data[space] !== 0x20) space++;
    if (space >= data.length) break;
    const len = Number.parseInt(utf8.decode(data.subarray(pos, space)), 10);
    if (!Number.isFinite(len) || len <= 0 || pos + len > data.length) break;

    const lineBytes = data.subarray(space + 1, pos + len);
    const end = lineBytes.length > 0 && lineBytes[lineBytes.length - 1] === 0x0a ? lineBytes.length - 1 : lineBytes.length;
    const line = utf8.decode(lineBytes.subarray(0, end));
    if (line.startsWith("path=")) path = line.slice(5);
    pos += len;
  }
  return path;
}

function parseTar(data: Uint8Array): ArchiveListing {
  const raw: RawEntry[] = [];
  let truncated = false;
  let pos = 0;
  let longName: string | undefined;
  let paxPath: string | undefined;

  while (pos + 512 <= data.length) {
    const header = data.subarray(pos, pos + 512);
    if (header[0] === 0) break;

    const nameField = readString(data, pos, 100);
    const prefix = readString(data, pos + 345, 155);
    const size = readNumber(data, pos + 124, 12);
    const mtime = readNumber(data, pos + 136, 12);
    const type = String.fromCharCode(data[pos + 156]!);
    if (!Number.isFinite(size) || size < 0) throw new ArchiveError("corrupt");

    const dataStart = pos + 512;
    const next = dataStart + Math.ceil(size / 512) * 512;
    const content = data.subarray(dataStart, Math.min(dataStart + size, data.length));

    if (type === "L") {
      longName = utf8.decode(content).replace(/\0+$/, "").trim();
    } else if (type === "x") {
      paxPath = parsePaxPath(content);
    } else if (type !== "g") {
      const rawName = paxPath ?? longName ?? (prefix ? `${prefix}/${nameField}` : nameField);
      longName = undefined;
      paxPath = undefined;

      const isDir = type === "5" || nameField.endsWith("/");
      const isFile = type === "0" || type === "\0" || type === "7";
      if (isDir || isFile) {
        const path = normalizePath(rawName);
        if (path) {
          if (raw.length >= MAX_ENTRIES) {
            truncated = true;
            break;
          }
          raw.push({
            path,
            isDir,
            size: isDir ? null : size,
            modified: mtime > 0 ? mtime * 1000 : undefined,
          });
        }
      }
    }

    if (next <= pos) break;
    pos = next;
  }

  return buildListing(raw, truncated);
}

async function gunzipLimited(buf: ArrayBuffer, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new ArchiveError("unsupported");
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new ArchiveError("tooLarge");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function parseLibarchive(buf: ArrayBuffer): Promise<ArchiveListing> {
  const [{ libarchiveWasm, ArchiveReader }, wasmUrl] = await Promise.all([
    import("libarchive-wasm"),
    import("libarchive-wasm/dist/libarchive.wasm?url"),
  ]);
  const mod = await libarchiveWasm({ locateFile: () => wasmUrl.default });
  let reader: InstanceType<typeof ArchiveReader> | undefined;
  const raw: RawEntry[] = [];
  let truncated = false;

  try {
    reader = new ArchiveReader(mod, new Int8Array(buf));
    for (const entry of reader.entries()) {
      const path = normalizePath(entry.getPathname());
      if (!path) continue;
      const filetype = entry.getFiletype();
      const isDir = filetype === "Directory";
      if (!isDir && filetype !== "File") continue;
      if (raw.length >= MAX_ENTRIES) {
        truncated = true;
        continue;
      }
      const mtime = entry.getModificationTime();
      raw.push({
        path,
        isDir,
        size: isDir ? null : entry.getSize(),
        modified: mtime > 0 ? mtime : undefined,
      });
    }
    return buildListing(raw, truncated);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/passphrase|password|encrypt/i.test(message)) throw new ArchiveError("encrypted");
    throw new ArchiveError("corrupt");
  } finally {
    try {
      reader?.free();
    } catch {
      // Ignore cleanup errors from a partially initialized archive.
    }
  }
}

export async function parseArchive(name: string, buf: ArrayBuffer): Promise<ArchiveListing> {
  const lower = name.toLowerCase();
  let kind: "zip" | "tar" | "tgz" | "rar" | "7z" | null = null;
  if (lower.endsWith(".zip")) kind = "zip";
  else if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) kind = "tgz";
  else if (lower.endsWith(".tar")) kind = "tar";
  else if (lower.endsWith(".rar")) kind = "rar";
  else if (lower.endsWith(".7z")) kind = "7z";
  if (!kind) throw new ArchiveError("unsupported");

  try {
    if (kind === "zip" || kind === "rar" || kind === "7z") return await parseLibarchive(buf);
    const data = kind === "tgz" ? await gunzipLimited(buf, MAX_TAR_BYTES) : new Uint8Array(buf);
    return parseTar(data);
  } catch (e) {
    if (e instanceof ArchiveError) throw e;
    throw new ArchiveError("corrupt");
  }
}
