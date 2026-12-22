/**
 * Dependency-free, read-only spreadsheet reader for the preview dialog.
 *
 * Supports:
 *  - .xlsx / .xlsm  (OOXML: ZIP + SpreadsheetML XML)
 *  - .xls           (BIFF8 inside an OLE2 compound file)
 *
 * XML is parsed with a tiny tag scanner and rendered by React as plain text, so no
 * HTML from the file is ever injected into the page. Output is capped to MAX_ROWS x
 * MAX_COLS cells to keep the dialog responsive.
 */

export const MAX_ROWS = 200;
export const MAX_COLS = 50;

export interface SheetData {
  name: string;
  rows: string[][];
}

export interface SpreadsheetData {
  sheets: SheetData[];
  truncated: boolean;
}

export type SheetErrorCode = "unsupported" | "encrypted" | "corrupt";

export class SpreadsheetError extends Error {
  constructor(readonly code: SheetErrorCode) {
    super(code);
    this.name = "SpreadsheetError";
  }
}

const corrupt = () => new SpreadsheetError("corrupt");

export async function parseSpreadsheet(buf: ArrayBuffer): Promise<SpreadsheetData> {
  const u8 = new Uint8Array(buf);
  const sig = (bytes: number[]) => bytes.every((b, i) => u8[i] === b);
  if (u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4b) return parseOOXML(u8);
  if (u8.length >= 8 && sig([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return parseXls(u8);
  throw new SpreadsheetError("unsupported");
}

// ---------------------------------------------------------------------------
// Minimal XML scanner
// ---------------------------------------------------------------------------

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

const localName = (n: string) => {
  const i = n.lastIndexOf(":");
  return i < 0 ? n : n.slice(i + 1);
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return ENTITIES[e] ?? m;
  });
}

function parseAttrs(s: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) attrs[m[1]!] = decodeEntities(m[2] ?? m[3] ?? "");
  return attrs;
}

function parseXml(src: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];
  const top = () => stack[stack.length - 1]!;
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      top().text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top().text += decodeEntities(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      const e = src.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt + 9);
      top().text += src.slice(lt + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
      continue;
    }
    if (src.startsWith("<?", lt)) {
      const e = src.indexOf("?>", lt + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (src.startsWith("<!", lt)) {
      let depth = 1;
      let j = lt + 2;
      while (j < n && depth > 0) {
        if (src[j] === "<") depth++;
        else if (src[j] === ">") depth--;
        j++;
      }
      i = j;
      continue;
    }
    // Find the closing '>' while ignoring '>' inside quoted attributes.
    let gt = lt + 1;
    let quote = "";
    for (; gt < n; gt++) {
      const ch = src[gt]!;
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
    }
    if (gt >= n) break;
    let inner = src.slice(lt + 1, gt);
    i = gt + 1;
    if (inner[0] === "/") {
      const name = localName(inner.slice(1).trim());
      for (let k = stack.length - 1; k > 0; k--) {
        if (localName(stack[k]!.name) === name) {
          stack.length = k;
          break;
        }
      }
      continue;
    }
    const selfClosing = inner.endsWith("/");
    if (selfClosing) inner = inner.slice(0, -1);
    const m = /^([^\s/>]+)/.exec(inner);
    if (!m) continue;
    const node: XmlNode = { name: m[1]!, attrs: parseAttrs(inner.slice(m[1]!.length)), children: [], text: "" };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

function childrenOf(node: XmlNode, local: string): XmlNode[] {
  return node.children.filter((c) => localName(c.name) === local);
}

function findAll(node: XmlNode, local: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (localName(c.name) === local) out.push(c);
    findAll(c, local, out);
  }
  return out;
}

function childOf(node: XmlNode, local: string): XmlNode | undefined {
  return node.children.find((c) => localName(c.name) === local);
}

function attrOf(node: XmlNode, local: string): string | undefined {
  for (const [k, v] of Object.entries(node.attrs)) if (localName(k) === local) return v;
  return undefined;
}

function textOf(node: XmlNode): string {
  return node.text + node.children.map(textOf).join("");
}

function descendantText(node: XmlNode, local: string): string {
  return findAll(node, local)
    .map(textOf)
    .join("");
}

// ---------------------------------------------------------------------------
// ZIP reader (STORE + DEFLATE)
// ---------------------------------------------------------------------------

type Unzip = (name: string) => Promise<Uint8Array>;

async function openZip(u8: Uint8Array): Promise<{ names: Set<string>; read: Unzip }> {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  const min = Math.max(0, u8.length - 22 - 0xffff);
  for (let i = u8.length - 22; i >= min; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw corrupt();
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  if (off === 0xffffffff || count === 0xffff) throw corrupt(); // ZIP64 not needed for normal sheets
  const entries = new Map<string, { method: number; compSize: number; offset: number }>();
  for (let k = 0; k < count; k++) {
    if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) throw corrupt();
    const method = dv.getUint16(off + 10, true);
    const compSize = dv.getUint32(off + 20, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const localOff = dv.getUint32(off + 42, true);
    const name = new TextDecoder().decode(u8.subarray(off + 46, off + 46 + nameLen)).replace(/\\/g, "/");
    entries.set(name, { method, compSize, offset: localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  const read: Unzip = async (name) => {
    const e = entries.get(name);
    if (!e) throw corrupt();
    if (e.offset + 30 > u8.length || dv.getUint32(e.offset, true) !== 0x04034b50) throw corrupt();
    const nameLen = dv.getUint16(e.offset + 26, true);
    const extraLen = dv.getUint16(e.offset + 28, true);
    const start = e.offset + 30 + nameLen + extraLen;
    if (start + e.compSize > u8.length) throw corrupt();
    const comp = new Uint8Array(u8.subarray(start, start + e.compSize));
    if (e.method === 0) return comp;
    if (e.method !== 8) throw corrupt();
    const stream = new Response(comp).body!.pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  };
  return { names: new Set(entries.keys()), read };
}

// ---------------------------------------------------------------------------
// Excel date helpers
// ---------------------------------------------------------------------------

function isDateFormat(id: number, code: string | undefined): boolean {
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) return true;
  if (!code) return false;
  const cleaned = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
  return /[ymdhs]/i.test(cleaned);
}

const pad2 = (n: number) => String(n).padStart(2, "0");

function formatExcelDate(serial: number): string {
  if (!Number.isFinite(serial) || serial <= 0 || serial > 2958465) return String(serial);
  const days = Math.floor(serial);
  const frac = serial - days;
  let ms = Date.UTC(1899, 11, 30) + days * 86400000;
  if (serial < 60) ms += 86400000; // Excel's fictitious 1900-02-29
  const d = new Date(ms);
  const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const totalSec = Math.round(frac * 86400);
  if (totalSec === 0) return date;
  const h = Math.floor(totalSec / 3600) % 24;
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${date} ${pad2(h)}:${pad2(m)}${s ? ":" + pad2(s) : ""}`;
}

function formatNumber(v: number, isDate: boolean): string {
  if (!Number.isFinite(v)) return String(v);
  return isDate && v > 0 ? formatExcelDate(v) : String(v);
}

// ---------------------------------------------------------------------------
// OOXML (.xlsx / .xlsm)
// ---------------------------------------------------------------------------

async function parseOOXML(u8: Uint8Array): Promise<SpreadsheetData> {
  const zip = await openZip(u8);
  if (!zip.names.has("xl/workbook.xml")) throw new SpreadsheetError("unsupported");
  const text = async (name: string) => new TextDecoder().decode(await zip.read(name));

  const wb = parseXml(await text("xl/workbook.xml"));
  const relMap = new Map<string, string>();
  if (zip.names.has("xl/_rels/workbook.xml.rels")) {
    const rels = parseXml(await text("xl/_rels/workbook.xml.rels"));
    for (const rel of findAll(rels, "Relationship")) {
      if (rel.attrs.Id && rel.attrs.Target) relMap.set(rel.attrs.Id, rel.attrs.Target);
    }
  }

  const sst: string[] = [];
  if (zip.names.has("xl/sharedStrings.xml")) {
    const doc = parseXml(await text("xl/sharedStrings.xml"));
    for (const si of findAll(doc, "si")) sst.push(descendantText(si, "t"));
  }

  const dateXfs: boolean[] = [];
  if (zip.names.has("xl/styles.xml")) {
    const doc = parseXml(await text("xl/styles.xml"));
    const custom = new Map<number, string>();
    for (const nf of findAll(doc, "numFmt")) custom.set(Number(nf.attrs.numFmtId ?? 0), nf.attrs.formatCode ?? "");
    const cellXfs = findAll(doc, "cellXfs")[0];
    if (cellXfs) {
      for (const xf of childrenOf(cellXfs, "xf")) {
        const id = Number(xf.attrs.numFmtId ?? 0);
        dateXfs.push(isDateFormat(id, custom.get(id)));
      }
    }
  }

  const sheets: SheetData[] = [];
  let truncated = false;
  for (const sh of findAll(wb, "sheet")) {
    const rid = attrOf(sh, "id") ?? "";
    const target = relMap.get(rid);
    if (!target) continue;
    const path = resolveZipPath("xl", target);
    if (!zip.names.has(path)) continue;
    const parsed = parseSheetXml(parseXml(new TextDecoder().decode(await zip.read(path))), sst, dateXfs);
    truncated ||= parsed.truncated;
    sheets.push({ name: sh.attrs.name || String(sheets.length + 1), rows: parsed.rows });
  }
  if (!sheets.length) throw corrupt();
  return { sheets, truncated };
}

function resolveZipPath(baseDir: string, target: string): string {
  const raw = target.startsWith("/") ? target.slice(1) : baseDir + "/" + target;
  const out: string[] = [];
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheetXml(doc: XmlNode, sst: string[], dateXfs: boolean[]): { rows: string[][]; truncated: boolean } {
  const data = findAll(doc, "sheetData")[0];
  if (!data) return { rows: [], truncated: false };
  const rows: (string[] | undefined)[] = [];
  let truncated = false;
  let lastRow = 0;
  for (const rowEl of childrenOf(data, "row")) {
    const rAttr = Number(rowEl.attrs.r ?? "");
    const rowNo = Number.isFinite(rAttr) && rAttr > 0 ? rAttr : lastRow + 1;
    lastRow = rowNo;
    if (rowNo > MAX_ROWS) {
      truncated = true;
      continue;
    }
    const cells = new Map<number, string>();
    let colCursor = 0;
    for (const c of childrenOf(rowEl, "c")) {
      const ref = c.attrs.r;
      let col = colCursor;
      if (ref) {
        const m = /^([A-Za-z]+)/.exec(ref);
        if (m) col = colIndex(m[1]!);
      }
      colCursor = col + 1;
      if (col >= MAX_COLS) {
        truncated = true;
        continue;
      }
      const t = c.attrs.t ?? "n";
      const v = childOf(c, "v");
      const raw = v ? textOf(v) : "";
      let val = raw;
      if (t === "inlineStr") val = descendantText(c, "t");
      else if (t === "s") val = sst[Number(raw)] ?? "";
      else if (t === "b") val = raw === "1" ? "TRUE" : "FALSE";
      else if (t === "n" && raw !== "") {
        const num = Number(raw);
        const xf = Number(c.attrs.s ?? 0);
        if (Number.isFinite(num) && dateXfs[xf]) val = formatExcelDate(num);
      }
      if (val !== "") cells.set(col, val);
    }
    if (cells.size) {
      let last = -1;
      for (const k of cells.keys()) if (k > last) last = k;
      const arr: string[] = [];
      for (let i = 0; i <= last; i++) arr.push(cells.get(i) ?? "");
      rows[rowNo - 1] = arr;
    }
  }
  const out: string[][] = [];
  for (let i = 0; i < rows.length; i++) out.push(rows[i] ?? []);
  while (out.length && out[out.length - 1]!.length === 0) out.pop();
  return { rows: out, truncated };
}

// ---------------------------------------------------------------------------
// Legacy .xls — OLE2 compound file + BIFF8 records
// ---------------------------------------------------------------------------

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readCfbStream(u8: Uint8Array, wanted: string[]): Uint8Array {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 512) throw corrupt();
  const secSize = 1 << dv.getUint16(30, true);
  const miniSize = 1 << dv.getUint16(32, true);
  if (secSize < 128 || secSize > 65536 || miniSize < 8) throw corrupt();
  const numFat = dv.getUint32(44, true);
  const firstDir = dv.getUint32(48, true);
  const miniCutoff = dv.getUint32(56, true);
  const firstMiniFat = dv.getUint32(60, true);
  const numMiniFat = dv.getUint32(64, true);
  const firstDifat = dv.getUint32(68, true);
  const numDifat = dv.getUint32(72, true);
  const sectorOff = (sid: number) => (sid + 1) * secSize;

  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const v = dv.getUint32(76 + i * 4, true);
    if (v !== FREESECT && v !== ENDOFCHAIN) fatSectors.push(v);
  }
  let dif = firstDifat;
  for (let guard = 0; dif !== ENDOFCHAIN && dif !== FREESECT && guard <= numDifat + 1; guard++) {
    const base = sectorOff(dif);
    if (base + secSize > u8.length) break;
    const per = secSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const v = dv.getUint32(base + i * 4, true);
      if (v !== FREESECT && v !== ENDOFCHAIN) fatSectors.push(v);
    }
    dif = dv.getUint32(base + per * 4, true);
  }

  const fat: number[] = [];
  for (const sid of fatSectors.slice(0, numFat)) {
    const base = sectorOff(sid);
    if (base + secSize > u8.length) throw corrupt();
    for (let i = 0; i < secSize / 4; i++) fat.push(dv.getUint32(base + i * 4, true));
  }

  const readChain = (start: number, limit?: number): Uint8Array => {
    const parts: Uint8Array[] = [];
    let total = 0;
    let sid = start;
    const seen = new Set<number>();
    while (sid !== ENDOFCHAIN && sid !== FREESECT) {
      if (sid >= fat.length || seen.has(sid)) throw corrupt();
      seen.add(sid);
      const base = sectorOff(sid);
      if (base + secSize > u8.length) throw corrupt();
      parts.push(u8.subarray(base, base + secSize));
      total += secSize;
      if (limit !== undefined && total >= limit) break;
      sid = fat[sid]!;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return limit !== undefined ? out.subarray(0, Math.min(limit, out.length)) : out;
  };

  const dir = readChain(firstDir);
  const dirDv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  interface DirEntry {
    name: string;
    type: number;
    start: number;
    size: number;
  }
  const dirs: DirEntry[] = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = dirDv.getUint16(off + 64, true);
    if (nameLen < 2 || nameLen > 64) break;
    const name = new TextDecoder("utf-16le").decode(dir.subarray(off, off + nameLen - 2));
    dirs.push({ name, type: dirDv.getUint8(off + 66), start: dirDv.getUint32(off + 116, true), size: dirDv.getUint32(off + 120, true) });
  }
  const lower = wanted.map((w) => w.toLowerCase());
  const entry = dirs.find((d) => d.type === 2 && lower.includes(d.name.toLowerCase()));
  if (!entry) throw corrupt();
  if (entry.size >= miniCutoff) return readChain(entry.start, entry.size);

  // Small stream: lives in the mini stream inside the root entry.
  const root = dirs.find((d) => d.type === 5);
  if (!root) throw corrupt();
  const miniStream = readChain(root.start, root.size);
  const miniFatBytes = numMiniFat ? readChain(firstMiniFat, numMiniFat * secSize) : new Uint8Array();
  const mfv = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
  const parts: Uint8Array[] = [];
  let sid = entry.start;
  const seen = new Set<number>();
  while (sid !== ENDOFCHAIN && sid !== FREESECT) {
    if (seen.has(sid) || (sid + 1) * miniSize > miniStream.length || sid * 4 + 4 > miniFatBytes.length) throw corrupt();
    seen.add(sid);
    parts.push(miniStream.subarray(sid * miniSize, (sid + 1) * miniSize));
    sid = mfv.getUint32(sid * 4, true);
  }
  const out = new Uint8Array(Math.min(entry.size, parts.length * miniSize));
  let off = 0;
  for (const p of parts) {
    if (off >= out.length) break;
    const take = Math.min(p.length, out.length - off);
    out.set(p.subarray(0, take), off);
    off += take;
  }
  return out;
}

interface BiffRecord {
  id: number;
  off: number;
  len: number;
}

function readBiffString(stream: Uint8Array, dv: DataView, off: number): { text: string; next: number } {
  const cch = dv.getUint16(off, true);
  const flags = dv.getUint8(off + 2);
  const wide = (flags & 1) !== 0;
  const start = off + 3;
  const byteLen = cch * (wide ? 2 : 1);
  if (start + byteLen > stream.length) throw corrupt();
  let text = "";
  if (wide) for (let i = 0; i < cch; i++) text += String.fromCharCode(dv.getUint16(start + i * 2, true));
  else for (let i = 0; i < cch; i++) text += String.fromCharCode(stream[start + i]!);
  return { text, next: start + byteLen };
}

function decodeRk(rk: number): number {
  let v: number;
  if (rk & 2) v = (rk | 0) >> 2;
  else {
    const buf = new ArrayBuffer(8);
    const dv = new DataView(buf);
    dv.setUint32(4, rk & 0xfffffffc, true);
    v = dv.getFloat64(0, true);
  }
  return rk & 1 ? v / 100 : v;
}

/** Reader over one SST record plus its CONTINUE records, where each continuation may start with a new encoding flag. */
class SegReader {
  private si = 0;
  private pos = 0;
  constructor(private readonly segs: Uint8Array[]) {}

  private advance() {
    while (this.si < this.segs.length && this.pos >= this.segs[this.si]!.length) {
      this.si++;
      this.pos = 0;
    }
  }
  eof(): boolean {
    this.advance();
    return this.si >= this.segs.length;
  }
  segmentFinished(): boolean {
    return this.pos >= this.segs[this.si]!.length;
  }
  nextSegment() {
    this.si++;
    this.pos = 0;
  }
  currentSegment(): Uint8Array {
    return this.segs[this.si]!;
  }
  offset(): number {
    return this.pos;
  }
  advanceBy(n: number) {
    this.pos += n;
  }
  readRaw(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let o = 0;
    while (o < n) {
      this.advance();
      if (this.si >= this.segs.length) throw corrupt();
      const seg = this.segs[this.si]!;
      const take = Math.min(n - o, seg.length - this.pos);
      out.set(seg.subarray(this.pos, this.pos + take), o);
      this.pos += take;
      o += take;
    }
    return out;
  }
  u8(): number {
    return this.readRaw(1)[0]!;
  }
  u16(): number {
    const b = this.readRaw(2);
    return b[0]! | (b[1]! << 8);
  }
  u32(): number {
    const b = this.readRaw(4);
    return (b[0]! | (b[1]! << 8) | (b[2]! << 16) | (b[3]! << 24)) >>> 0;
  }
  skip(n: number) {
    this.readRaw(n);
  }
}

function parseSst(segs: Uint8Array[]): string[] {
  const r = new SegReader(segs);
  r.u32(); // total string count
  const unique = r.u32();
  const out: string[] = [];
  for (let k = 0; k < unique && !r.eof(); k++) {
    const cch = r.u16();
    const grbit = r.u8();
    let wide = (grbit & 1) !== 0;
    const rich = (grbit & 8) !== 0;
    const ext = (grbit & 4) !== 0;
    const cRun = rich ? r.u16() : 0;
    const cbExt = ext ? r.u32() : 0;
    let text = "";
    let remaining = cch;
    while (remaining > 0) {
      if (r.segmentFinished()) {
        r.nextSegment();
        if (r.eof()) throw corrupt();
        wide = (r.u8() & 1) !== 0; // CONTINUE records restart with an option byte inside character data
        continue;
      }
      const seg = r.currentSegment();
      const pos = r.offset();
      const unit = wide ? 2 : 1;
      const avail = Math.floor((seg.length - pos) / unit);
      if (avail <= 0) {
        r.advanceBy(seg.length - pos);
        continue;
      }
      const take = Math.min(remaining, avail);
      if (wide) for (let i = 0; i < take; i++) text += String.fromCharCode(seg[pos + i * 2]! | (seg[pos + i * 2 + 1]! << 8));
      else for (let i = 0; i < take; i++) text += String.fromCharCode(seg[pos + i]!);
      r.advanceBy(take * unit);
      remaining -= take;
    }
    if (cRun) r.skip(cRun * 4);
    if (cbExt) r.skip(cbExt);
    out.push(text);
  }
  return out;
}

function parseXls(u8: Uint8Array): SpreadsheetData {
  const stream = readCfbStream(u8, ["Workbook", "Book"]);
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  if (stream.length < 8) throw corrupt();

  const recAt = (pos: number): BiffRecord | null => {
    if (pos + 4 > stream.length) return null;
    return { id: dv.getUint16(pos, true), off: pos + 4, len: dv.getUint16(pos + 2, true) };
  };

  // Workbook globals substream.
  const globals: BiffRecord[] = [];
  let pos = 0;
  const first = recAt(0);
  if (!first || first.id !== 0x0809) throw corrupt();
  let encrypted = false;
  while (pos + 4 <= stream.length) {
    const r = recAt(pos)!;
    if (r.off + r.len > stream.length) break;
    pos = r.off + r.len;
    globals.push(r);
    if (r.id === 0x002f) encrypted = true; // FILEPASS
    if (r.id === 0x000a) break; // EOF
  }
  if (encrypted) throw new SpreadsheetError("encrypted");

  const bounds: { pos: number; type: number; name: string }[] = [];
  const formats = new Map<number, string>();
  const xfFmtIds: number[] = [];
  let sst: string[] = [];
  for (let i = 0; i < globals.length; i++) {
    const r = globals[i]!;
    if (r.id === 0x0085 && r.len >= 8) {
      const lbPlyPos = dv.getUint32(r.off, true);
      const type = dv.getUint8(r.off + 5);
      const cch = stream[r.off + 6]!;
      const wide = (stream[r.off + 7]! & 1) !== 0;
      const start = r.off + 8;
      let name = "";
      if (wide) for (let k = 0; k < cch; k++) name += String.fromCharCode(dv.getUint16(start + k * 2, true));
      else for (let k = 0; k < cch; k++) name += String.fromCharCode(stream[start + k]!);
      bounds.push({ pos: lbPlyPos, type, name });
    } else if (r.id === 0x00e0 && r.len >= 4) {
      xfFmtIds.push(dv.getUint16(r.off + 2, true));
    } else if (r.id === 0x041e && r.len >= 4) {
      const ifmt = dv.getUint16(r.off, true);
      formats.set(ifmt, readBiffString(stream, dv, r.off + 2).text);
    } else if (r.id === 0x00fc) {
      const segs: Uint8Array[] = [stream.subarray(r.off, r.off + r.len)];
      while (i + 1 < globals.length && globals[i + 1]!.id === 0x003c) {
        const c = globals[++i]!;
        segs.push(stream.subarray(c.off, c.off + c.len));
      }
      sst = parseSst(segs);
    }
  }
  const dateXfs = xfFmtIds.map((id) => isDateFormat(id, formats.get(id)));

  const sheets: SheetData[] = [];
  let truncated = false;
  for (const b of bounds) {
    if (b.type !== 0 && b.type !== 1) continue; // worksheets and macro sheets only
    const parsed = parseBiffSheet(stream, dv, b.pos, sst, dateXfs, recAt);
    if (!parsed) continue;
    truncated ||= parsed.truncated;
    sheets.push({ name: b.name || `Sheet${sheets.length + 1}`, rows: parsed.rows });
  }
  if (!sheets.length) throw corrupt();
  return { sheets, truncated };
}

function parseBiffSheet(
  stream: Uint8Array,
  dv: DataView,
  start: number,
  sst: string[],
  dateXfs: boolean[],
  recAt: (pos: number) => BiffRecord | null,
): { rows: string[][]; truncated: boolean } | null {
  const first = recAt(start);
  if (!first || first.id !== 0x0809) return null;
  const cells = new Map<number, Map<number, string>>();
  let maxRow = -1;
  let truncated = false;
  let pendingFormula: { r: number; c: number; xf: number } | null = null;

  const setCell = (r: number, c: number, value: string) => {
    if (r >= MAX_ROWS || c >= MAX_COLS) {
      truncated = true;
      return;
    }
    if (value === "") return;
    let row = cells.get(r);
    if (!row) cells.set(r, (row = new Map()));
    row.set(c, value);
    if (r > maxRow) maxRow = r;
  };
  const isDate = (xf: number) => !!dateXfs[xf];

  let pos = start;
  while (pos + 4 <= stream.length) {
    const rec = recAt(pos);
    if (!rec) break;
    const { id, off: d, len: L } = rec;
    if (d + L > stream.length) break;
    pos = d + L;
    if (id === 0x000a) break; // EOF
    if (id === 0x0203 && L >= 14) {
      // NUMBER
      setCell(dv.getUint16(d, true), dv.getUint16(d + 2, true), formatNumber(dv.getFloat64(d + 6, true), isDate(dv.getUint16(d + 4, true))));
    } else if (id === 0x027e && L >= 10) {
      // RK
      setCell(dv.getUint16(d, true), dv.getUint16(d + 2, true), formatNumber(decodeRk(dv.getUint32(d + 6, true)), isDate(dv.getUint16(d + 4, true))));
    } else if (id === 0x00bd && L >= 6) {
      // MULRK
      const r = dv.getUint16(d, true);
      const colFirst = dv.getUint16(d + 2, true);
      const count = Math.floor((L - 6) / 6);
      for (let k = 0; k < count; k++) {
        const p = d + 4 + k * 6;
        setCell(r, colFirst + k, formatNumber(decodeRk(dv.getUint32(p + 2, true)), isDate(dv.getUint16(p, true))));
      }
    } else if (id === 0x00fd && L >= 10) {
      // LABELSST
      const idx = dv.getUint32(d + 6, true);
      setCell(dv.getUint16(d, true), dv.getUint16(d + 2, true), sst[idx] ?? "");
    } else if (id === 0x0204 && L >= 9) {
      // LABEL
      setCell(dv.getUint16(d, true), dv.getUint16(d + 2, true), readBiffString(stream, dv, d + 6).text);
    } else if (id === 0x0205 && L >= 8) {
      // BOOLERR
      const r = dv.getUint16(d, true);
      const c = dv.getUint16(d + 2, true);
      const val = dv.getUint8(d + 6);
      const isErr = dv.getUint8(d + 7);
      setCell(r, c, isErr ? "#ERR" : val ? "TRUE" : "FALSE");
    } else if (id === 0x0006 && L >= 14) {
      // FORMULA (cached result)
      const r = dv.getUint16(d, true);
      const c = dv.getUint16(d + 2, true);
      const xf = dv.getUint16(d + 4, true);
      const special = dv.getUint16(d + 12, true) === 0xffff;
      if (!special) setCell(r, c, formatNumber(dv.getFloat64(d + 6, true), isDate(xf)));
      else {
        const kind = dv.getUint8(d + 6);
        if (kind === 0) pendingFormula = { r, c, xf };
        else if (kind === 1) setCell(r, c, dv.getUint8(d + 8) ? "TRUE" : "FALSE");
        else if (kind === 2) setCell(r, c, "#ERR");
      }
    } else if (id === 0x0207 && pendingFormula && L >= 3) {
      // STRING (result of the previous formula)
      const { text } = readBiffString(stream, dv, d);
      const { r, c, xf } = pendingFormula;
      pendingFormula = null;
      setCell(r, c, text);
      if (isDate(xf) && /^[\d.]+$/.test(text)) setCell(r, c, formatExcelDate(Number(text)));
    }
  }

  const rows: string[][] = [];
  for (let r = 0; r <= maxRow; r++) {
    const row = cells.get(r);
    if (!row || !row.size) {
      rows.push([]);
      continue;
    }
    let last = -1;
    for (const k of row.keys()) if (k > last) last = k;
    const arr: string[] = [];
    for (let c = 0; c <= last; c++) arr.push(row.get(c) ?? "");
    rows.push(arr);
  }
  while (rows.length && rows[rows.length - 1]!.length === 0) rows.pop();
  return { rows, truncated };
}
