import { DriverError, normalizePath, type ByteRange } from "@cf-pan/sdk";
import type { Context } from "hono";
import type { AppEnv } from "../env";
import { verifySign } from "../lib/auth";
import { ApiError, forbidden, unauthorized } from "../lib/http";
import { VFS } from "../fs/vfs";

/** Parse a single-range `Range` header against a known size. Multi-range → ignored. */
function parseRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
  const m = header && /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return undefined;
  if (size <= 0) return "unsatisfiable";
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (suffix <= 0) return "unsatisfiable";
    const offset = Math.max(0, size - suffix);
    return { offset, length: size - offset };
  }
  const offset = Number(m[1]);
  if (offset >= size) return "unsatisfiable";
  if (!m[2]) return { offset, length: size - offset };
  const end = Math.min(Number(m[2]), size - 1);
  return end < offset ? undefined : { offset, length: end - offset + 1 };
}

function disposition(name: string, attachment: boolean) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${attachment ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

const PASS_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

/** Placeholder content types that tell the browser nothing; prefer our extension-based guess. */
const GENERIC_TYPES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/binary",
  "application/download",
  "application/force-download",
  "application/unknown",
]);
const genericType = (t: string | null | undefined) => GENERIC_TYPES.has((t ?? "").split(";")[0].trim().toLowerCase());

/** GET /d/<real path>?sign=… */
export async function download(c: Context<AppEnv>) {
  // Decode the raw URL once (c.req.path is already decodeURI'd; decoding again breaks names with "%").
  const real = normalizePath(new URL(c.req.url).pathname.slice(2).split("/").map((seg) => decodeURIComponent(seg)).join("/"));
  const sign = c.req.query("sign");
  if (sign) {
    if (!(await verifySign(c.env, real, sign))) throw new ApiError(403, "BAD_SIGNATURE", "link is invalid or has expired");
  } else {
    const user = c.get("user");
    if (!user) throw unauthorized();
    const base = normalizePath(user.basePath);
    if (base !== "/" && real !== base && !real.startsWith(base + "/")) throw forbidden();
  }
  // `proxy=1` forces the Worker to stream the bytes so the response headers we set —
  // content-type, inline disposition, CSP — always apply, even on mounts configured for
  // 302 redirects. Used by the previewer (always for pdf/text/sheets, as a fallback for
  // media that fails to load directly).
  return serveFile(c.req.raw, c.env, real, {
    attachment: c.req.query("dl") === "1",
    forceProxy: c.req.query("proxy") === "1",
    cacheable: c.req.query("dl") !== "1",
  });
}

export interface ServeOptions {
  attachment?: boolean;
  /** Never 302 to the upstream, even if the mount is in redirect mode (e.g. for WebDAV clients). */
  forceProxy?: boolean;
  /** Allow short private browser caching for inline images (grid thumbnail → preview reuse). */
  cacheable?: boolean;
}

/** Stream (or redirect to) a file at an absolute real path. Caller has done authorisation. */
export async function serveFile(req: Request, env: AppEnv["Bindings"], real: string, opts: ServeOptions = {}): Promise<Response> {
  const vfs = new VFS(env);
  try {
    return await streamFile(req, vfs, real, opts, false);
  } catch (err) {
    // A cached object entry can briefly outlive an overwrite/copy/rename. Retry once with
    // fresh metadata before reporting the file as missing, which also repairs stale sizes.
    if (DriverError.from(err).code !== "NOT_FOUND") throw err;
    return streamFile(req, vfs, real, opts, true);
  }
}

async function streamFile(req: Request, vfs: VFS, real: string, opts: ServeOptions, fresh: boolean): Promise<Response> {
  const stat = await vfs.stat(real, fresh);
  if (stat.isDir) throw new DriverError("NOT_FOUND", "not a file");
  const range = parseRange(req.headers.get("range") ?? undefined, stat.size);
  if (range === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${stat.size}` } });
  }

  const { link, entry, mode, supportsRange } = await vfs.link(
    real,
    {
      range,
      ip: req.headers.get("cf-connecting-ip") ?? undefined,
      userAgent: req.headers.get("user-agent") ?? undefined,
    },
    fresh,
  );

  // Inline images (e.g. the grid thumbnail) and PDFs (multiple range requests from the
  // browser's PDF viewer) may be reused for the preview without a round trip.
  // Signed URLs are per list response, so a 5-minute private cache is safe and short-lived.
  const baseMime = (entry.mime ?? "").split(";")[0].trim().toLowerCase();
  const cachePreview = !!opts.cacheable && !opts.attachment && (baseMime.startsWith("image/") || baseMime === "application/pdf");
  const headers = new Headers({
    "content-disposition": disposition(entry.name, !!opts.attachment),
    "x-content-type-options": "nosniff",
    "cache-control": cachePreview ? "private, max-age=300" : "private, max-age=0",
  });
  const isPdf = (type: string | null) => (type ?? "").split(";")[0].trim().toLowerCase() === "application/pdf";
  // User content is served from the app origin: never let it run script there.
  const setCsp = (type: string | null) => {
    if (!isPdf(type)) headers.set("content-security-policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'");
  };

  if ("url" in link) {
    if (mode === "redirect" && !link.headers && !opts.forceProxy) {
      // Cache the redirect briefly for inline images so the previewer can reuse the grid thumbnail;
      // if the upstream URL expires inside that window the media fallback retries via proxy=1.
      return new Response(null, { status: 302, headers: { location: link.url, "cache-control": cachePreview ? "private, max-age=60" : "no-store" } });
    }
    const upstreamHeaders = new Headers(link.headers);
    const rh = req.headers.get("range");
    if (rh) upstreamHeaders.set("range", rh);
    const res = await fetch(link.url, { headers: upstreamHeaders, redirect: "follow" });
    if (!res.ok) throw new DriverError("UPSTREAM", `storage returned HTTP ${res.status}`);
    for (const h of PASS_HEADERS) {
      const v = res.headers.get(h);
      if (v) headers.set(h, v);
    }
    const upstreamType = res.headers.get("content-type");
    if (genericType(upstreamType)) headers.set("content-type", entry.mime ?? "application/octet-stream");
    else headers.set("content-type", upstreamType!);
    setCsp(headers.get("content-type"));
    return new Response(res.body, { status: res.status, headers });
  }

  const bodyType = genericType(link.contentType) ? entry.mime : link.contentType;
  headers.set("content-type", bodyType ?? "application/octet-stream");
  setCsp(headers.get("content-type"));
  if (link.etag) headers.set("etag", link.etag);
  const total = link.size ?? stat.size;
  // Drivers that support Range can serve later PDF-viewer range requests without a full refetch.
  if (supportsRange) headers.set("accept-ranges", "bytes");
  if (link.range) {
    headers.set("accept-ranges", "bytes");
    headers.set("content-range", `bytes ${link.range.offset}-${link.range.offset + link.range.length - 1}/${link.range.total}`);
    headers.set("content-length", String(link.range.length));
    return new Response(link.body, { status: 206, headers });
  }
  if (total) headers.set("content-length", String(total));
  return new Response(link.body, { status: 200, headers });
}
