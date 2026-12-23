import { useQuery } from "@tanstack/react-query";
import { Check, Loader2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TruncatedText } from "@/components/ui/truncated-text";
import { errorMessage } from "@/lib/api";
import { ArchiveError, parseArchive, type ArchiveListing } from "@/lib/archive";
import { fileKind, formatDate, formatSize, withQuery, type FileKind } from "@/lib/format";
import { playPreviewOpenFlip, type PreviewOrigin } from "@/lib/preview-transition";
import { MAX_COLS, MAX_ROWS, SpreadsheetError, parseSpreadsheet, type SpreadsheetData } from "@/lib/spreadsheet";
import type { FileItem } from "@/lib/types";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { FileIcon } from "./file-icon";

/** Text previews read at most this many bytes. */
const TEXT_LIMIT = 1024 * 1024;
/** Spreadsheets are parsed in the browser, so cap downloads at 20 MB. */
const SHEET_LIMIT = 20 * 1024 * 1024;
/** Office documents are parsed in the browser too. */
const DOCX_LIMIT = 20 * 1024 * 1024;
const PPTX_LIMIT = 30 * 1024 * 1024;
/** Archives are downloaded whole and listed in the browser. */
const ARCHIVE_LIMIT = 50 * 1024 * 1024;

function sheetErrorText(e: unknown): string {
  const code = e instanceof SpreadsheetError ? e.code : "corrupt";
  if (code === "unsupported") return t("不支持的表格格式");
  if (code === "encrypted") return t("该表格文件已加密，无法预览");
  return t("该表格文件已损坏，无法解析");
}

function archiveErrorText(e: unknown): string {
  const code = e instanceof ArchiveError ? e.code : "corrupt";
  if (code === "unsupported") return t("该压缩格式暂不支持预览");
  if (code === "encrypted") return t("压缩包已加密，无法预览");
  if (code === "tooLarge") return t("压缩包解压后过大，无法预览");
  return t("该压缩包已损坏，无法解析");
}

/** 0 → "A", 25 → "Z", 26 → "AA" */
function columnLabel(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function SheetView({ data }: { data: SpreadsheetData }) {
  const [active, setActive] = useState(0);
  const sheet = data.sheets[Math.min(active, data.sheets.length - 1)]!;
  const cols = sheet.rows.reduce((m, r) => Math.max(m, r.length), 0);
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      {data.sheets.length > 1 && (
        <div className="flex max-h-20 max-w-full flex-wrap gap-1 overflow-auto">
          {data.sheets.map((s, i) => (
            <Button key={i} size="sm" variant={i === active ? "secondary" : "ghost"} className="h-7 px-2 text-xs" onClick={() => setActive(i)}>
              {s.name}
            </Button>
          ))}
        </div>
      )}
      {sheet.rows.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("此工作表为空")}</p>
      ) : (
        <div className="max-h-[var(--preview-max-h)] w-full max-w-full min-w-0 overflow-auto rounded-lg border">
          <table className="w-max border-collapse text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 min-w-10 border-b border-r bg-muted px-2 py-1" />
                {Array.from({ length: cols }, (_, c) => (
                  <th key={c} className="sticky top-0 z-10 min-w-16 border-b border-r bg-muted px-2 py-1 text-center font-normal text-muted-foreground">
                    {columnLabel(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((row, r) => (
                <tr key={r} className="even:bg-muted/30">
                  <th className="sticky left-0 z-10 border-b border-r bg-muted px-2 py-1 text-right font-normal text-muted-foreground">{r + 1}</th>
                  {Array.from({ length: cols }, (_, c) => (
                    <td key={c} className="max-w-64 whitespace-pre-wrap break-all border-b border-r px-2 py-1 align-top">
                      {row[c] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.truncated && (
        <p className="text-xs text-muted-foreground">{t("仅显示前 {rows} 行、{cols} 列", { rows: MAX_ROWS, cols: MAX_COLS })}</p>
      )}
    </div>
  );
}

function SheetPreview({ url, size }: { url: string; size: number }) {
  const tooLarge = size > SHEET_LIMIT;
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-sheet", url],
    enabled: !tooLarge,
    queryFn: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      try {
        return await parseSpreadsheet(buf);
      } catch (e) {
        throw new Error(sheetErrorText(e));
      }
    },
    staleTime: Infinity,
  });
  if (tooLarge) return <p className="py-10 text-center text-sm text-muted-foreground">{t("文件过大，无法预览")}</p>;
  if (isPending) return <Skeleton className="h-[min(60vh,var(--preview-max-h))] w-full" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  return <SheetView data={data} />;
}

/** Read at most `limit` bytes from a response body, then cancel the stream. */
async function readPrefix(res: Response, limit: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = value.subarray(0, limit - total);
      chunks.push(take);
      total += take.length;
      if (take.length < value.length) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function TextPreview({ url, size }: { url: string; size: number }) {
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-text", url],
    queryFn: async () => {
      const res = await fetch(url, { headers: size > TEXT_LIMIT ? { Range: `bytes=0-${TEXT_LIMIT - 1}` } : {} });
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      // A driver may ignore Range and reply 200 with the whole file: never buffer more than TEXT_LIMIT.
      const bytes = await readPrefix(res, TEXT_LIMIT);
      return new TextDecoder().decode(bytes);
    },
    staleTime: Infinity,
  });
  if (isPending) return <Skeleton className="h-[min(60vh,var(--preview-max-h))] w-full" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  return (
    <pre className="max-h-[var(--preview-max-h)] overflow-auto rounded-lg bg-muted p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
      {data}
      {size > TEXT_LIMIT && "\n\n… " + t("文件过大，仅显示前 1 MB")}
    </pre>
  );
}

function isMarkdown(item: FileItem): boolean {
  const dot = item.name.lastIndexOf(".");
  const ext = dot > 0 ? item.name.slice(dot + 1).toLowerCase() : "";
  return ext === "md" || ext === "markdown" || (item.mime ?? "").toLowerCase() === "text/markdown";
}

const MARKDOWN_CLASS =
  "max-h-[var(--preview-max-h)] overflow-auto rounded-lg border bg-card p-4 text-sm leading-relaxed break-words " +
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_h1]:mb-3 [&_h1]:mt-5 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight " +
  "[&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-base [&_h3]:font-semibold " +
  "[&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-0.5 " +
  "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground " +
  "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs " +
  "[&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:text-xs [&_pre_code]:bg-transparent [&_pre_code]:p-0 " +
  "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_td]:border [&_td]:px-2 [&_td]:py-1 " +
  "[&_img]:max-w-full [&_img]:rounded [&_hr]:my-4 [&_hr]:border-border";

function MarkdownPreview({ url, size }: { url: string; size: number }) {
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-markdown", url],
    queryFn: async () => {
      const res = await fetch(url, { headers: size > TEXT_LIMIT ? { Range: `bytes=0-${TEXT_LIMIT - 1}` } : {} });
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      const bytes = await readPrefix(res, TEXT_LIMIT);
      const [{ marked }, { default: DOMPurify }] = await Promise.all([import("marked"), import("dompurify")]);
      const html = await marked.parse(new TextDecoder().decode(bytes), { gfm: true, breaks: true });
      return DOMPurify.sanitize(html);
    },
    staleTime: Infinity,
  });
  if (isPending) return <Skeleton className="h-[min(60vh,var(--preview-max-h))] w-full" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className={MARKDOWN_CLASS} dangerouslySetInnerHTML={{ __html: data }} />
      {size > TEXT_LIMIT && <p className="text-xs text-muted-foreground">{t("文件过大，仅显示前 1 MB")}</p>}
    </div>
  );
}

function PreviewLoading({ label, className }: { label: string; className?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn("flex w-full items-center justify-center rounded-lg border bg-muted/40", className)}
    >
      <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function ArchiveView({ listing }: { listing: ArchiveListing }) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{t("共 {count} 个文件", { count: listing.fileCount })}</span>
        <span>{t("解压后 {size}", { size: formatSize(listing.totalSize) })}</span>
        {listing.truncated && <span>{t("仅显示前 {count} 项", { count: listing.entries.length })}</span>}
      </div>
      {listing.entries.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("压缩包为空")}</p>
      ) : (
        <div className="max-h-[var(--preview-max-h)] w-full max-w-full min-w-0 overflow-auto rounded-lg border">
          <table className="w-full table-fixed border-collapse text-xs">
            <thead>
              <tr>
                <th className="sticky top-0 z-10 bg-muted px-3 py-1.5 text-left font-normal text-muted-foreground">
                  {t("名称")}
                </th>
                <th className="sticky top-0 z-10 w-20 bg-muted px-3 py-1.5 text-right font-normal text-muted-foreground sm:w-24">
                  {t("大小")}
                </th>
                <th className="sticky top-0 z-10 hidden w-36 bg-muted px-3 py-1.5 text-right font-normal text-muted-foreground md:table-cell">
                  {t("修改时间")}
                </th>
              </tr>
            </thead>
            <tbody>
              {listing.entries.map((entry) => (
                <tr key={entry.path} className="border-t even:bg-muted/30">
                  <td className="max-w-0 px-3 py-1.5">
                    <div
                      className="flex min-w-0 items-center gap-1.5"
                      style={{ paddingLeft: Math.min(entry.depth, 8) * 14 }}
                    >
                      <FileIcon item={{ name: entry.name, isDir: entry.isDir }} className="size-4 shrink-0" />
                      <TruncatedText text={entry.name} className="min-w-0 flex-1" />
                    </div>
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                    {entry.isDir ? "-" : entry.size != null ? formatSize(entry.size) : "-"}
                  </td>
                  <td className="hidden px-3 py-1.5 text-right tabular-nums text-muted-foreground md:table-cell">
                    {formatDate(entry.modified)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ArchivePreview({ name, url, size }: { name: string; url: string; size: number }) {
  const tooLarge = size > ARCHIVE_LIMIT;
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-archive", url, name],
    enabled: !tooLarge,
    queryFn: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      try {
        return await parseArchive(name, buf);
      } catch (e) {
        throw new Error(archiveErrorText(e));
      }
    },
    staleTime: Infinity,
  });
  if (tooLarge) return <p className="py-10 text-center text-sm text-muted-foreground">{t("文件过大，无法预览")}</p>;
  if (isPending) return <PreviewLoading label={t("正在解析压缩包…")} className="h-[var(--preview-max-h)]" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  return <ArchiveView listing={data} />;
}

function DocxPreview({ url, size }: { url: string; size: number }) {
  const tooLarge = size > DOCX_LIMIT;
  const bodyRef = useRef<HTMLDivElement>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-docx", url],
    enabled: !tooLarge,
    queryFn: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.arrayBuffer();
    },
    staleTime: Infinity,
  });

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !data) return;
    let cancelled = false;
    setReady(false);
    setRenderError(null);
    el.innerHTML = "";
    import("docx-preview")
      .then(async ({ renderAsync }) => {
        if (cancelled) return;
        await renderAsync(data, el, undefined, { inWrapper: true, breakPages: true, ignoreHeight: true, useBase64URL: true });
        if (!cancelled) setReady(true);
      })
      .catch((e) => {
        if (!cancelled) setRenderError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
      el.innerHTML = "";
    };
  }, [data]);

  if (tooLarge) return <p className="py-10 text-center text-sm text-muted-foreground">{t("文件过大，无法预览")}</p>;
  if (isPending) return <PreviewLoading label={t("正在加载文档…")} className="h-[var(--preview-max-h)]" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  if (renderError) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: renderError })}</p>;
  return (
    <div className="relative">
      <div
        ref={bodyRef}
        aria-busy={!ready}
        className={cn(
          "max-h-[var(--preview-max-h)] overflow-auto rounded-lg border bg-muted/30 p-2 [&_.docx-wrapper]:!bg-transparent [&_.docx-wrapper]:!p-0",
          !ready && "invisible min-h-[var(--preview-max-h)]",
        )}
      />
      {!ready && <PreviewLoading label={t("正在渲染文档…")} className="absolute inset-0 h-full" />}
    </div>
  );
}

function PptxPreview({ url, size }: { url: string; size: number }) {
  const tooLarge = size > PPTX_LIMIT;
  const hostRef = useRef<HTMLDivElement>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const { data, isPending, error } = useQuery({
    queryKey: ["preview-pptx", url],
    enabled: !tooLarge,
    queryFn: async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.arrayBuffer();
    },
    staleTime: Infinity,
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !data) return;
    let cancelled = false;
    let previewer: ReturnType<typeof import("pptx-preview")["init"]> | undefined;
    setReady(false);
    setRenderError(null);
    host.innerHTML = "";
    const width = Math.min(960, Math.max(320, (host.clientWidth || 960) - 16));
    const height = Math.round((width * 9) / 16);
    import("pptx-preview")
      .then(async ({ init }) => {
        if (cancelled) return;
        previewer = init(host, { width, height, mode: "list" });
        await previewer.preview(data);
        if (!cancelled) setReady(true);
      })
      .catch((e) => {
        if (!cancelled) setRenderError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
      try {
        previewer?.destroy();
      } catch {
        // Already torn down by the renderer.
      }
      previewer = undefined;
      host.innerHTML = "";
    };
  }, [data]);

  if (tooLarge) return <p className="py-10 text-center text-sm text-muted-foreground">{t("文件过大，无法预览")}</p>;
  if (isPending) return <PreviewLoading label={t("正在加载文档…")} className="h-[var(--preview-max-h)]" />;
  if (error) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: error.message })}</p>;
  if (renderError) return <p className="text-sm text-destructive">{t("无法加载文件内容：{error}", { error: renderError })}</p>;
  return (
    <div className="relative">
      <div
        ref={hostRef}
        aria-busy={!ready}
        className={cn(
          "max-h-[var(--preview-max-h)] overflow-auto rounded-lg border bg-muted/30 p-2",
          !ready && "invisible min-h-[var(--preview-max-h)]",
        )}
      />
      {!ready && <PreviewLoading label={t("正在渲染文档…")} className="absolute inset-0 h-full" />}
    </div>
  );
}

/**
 * Images, audio and video usually work via a direct 302 to the upstream storage, which keeps
 * large media off the Worker. Only if that fails (upstream needs headers, serves a generic
 * content type, 302 itself…) retry once through the Worker proxy.
 */
function ImagePreview({ name, url, thumb }: { name: string; url: string; thumb?: string }) {
  const [attempt, setAttempt] = useState<"direct" | "proxy">("direct");
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const src = attempt === "direct" ? url : withQuery(url, "proxy", "1");
  const showThumb = !!thumb && thumb !== url && !thumbFailed;

  useEffect(() => {
    setLoaded(false);
  }, [src]);

  const onLoad = () => {
    const img = imgRef.current;
    // Decode before starting the crossfade so the first visible frame is sharp.
    if (!img) return setLoaded(true);
    void img.decode().then(
      () => setLoaded(true),
      () => setLoaded(true),
    );
  };

  if (failed) return <p className="py-10 text-center text-sm text-muted-foreground">{t("预览加载失败")}</p>;
  return (
    <div
      data-preview-image-stage=""
      data-preview-image-loaded={loaded ? "1" : "0"}
      className="relative flex h-[var(--preview-max-h)] w-full items-center justify-center overflow-hidden rounded-lg border bg-muted/40"
    >
      {showThumb && (
        <img
          data-preview-image-thumb=""
          src={thumb}
          alt=""
          aria-hidden="true"
          onError={() => setThumbFailed(true)}
          className={cn(
            "pointer-events-none absolute inset-0 size-full object-contain transition-opacity duration-300 ease-out motion-reduce:transition-none",
            loaded ? "opacity-0" : "opacity-100",
          )}
        />
      )}
      <div
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute z-20 flex items-center justify-center rounded-full bg-background/80 p-2 shadow-sm transition-opacity duration-200 motion-reduce:transition-none",
          loaded ? "opacity-0" : "opacity-100",
        )}
      >
        <Loader2 className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none" />
      </div>
      {!loaded && (
        <span role="status" aria-live="polite" className="sr-only">
          {t("正在加载图片…")}
        </span>
      )}
      <img
        ref={imgRef}
        data-preview-image-main=""
        src={src}
        alt={name}
        onLoad={onLoad}
        onError={() => {
          if (attempt === "direct") setAttempt("proxy");
          else setFailed(true);
        }}
        className={cn(
          "absolute inset-0 z-10 size-full object-contain transition-opacity duration-300 ease-out motion-reduce:transition-none",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

function AudioVideoPreview({ kind, url }: { kind: "video" | "audio"; url: string }) {
  const [attempt, setAttempt] = useState<"direct" | "proxy">("direct");
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="py-10 text-center text-sm text-muted-foreground">{t("预览加载失败")}</p>;
  const src = attempt === "direct" ? url : withQuery(url, "proxy", "1");
  const onError = () => {
    if (attempt === "direct") setAttempt("proxy");
    else setFailed(true);
  };
  return kind === "video" ? (
    <video src={src} controls autoPlay onError={onError} className="max-h-[var(--preview-max-h)] w-full max-w-full rounded-lg bg-black object-contain" />
  ) : (
    <audio src={src} controls autoPlay onError={onError} className="w-full" />
  );
}

function MediaPreview({ kind, name, url, thumb }: { kind: "image" | "video" | "audio"; name: string; url: string; thumb?: string }) {
  return kind === "image" ? <ImagePreview name={name} url={url} thumb={thumb} /> : <AudioVideoPreview kind={kind} url={url} />;
}

function kindLabel(kind: FileKind): string {
  switch (kind) {
    case "folder":
      return t("文件夹");
    case "image":
      return t("图片");
    case "video":
      return t("视频");
    case "audio":
      return t("音频");
    case "text":
      return t("文本");
    case "code":
      return t("代码");
    case "pdf":
      return t("PDF 文档");
    case "docx":
      return t("Word 文档");
    case "pptx":
      return t("演示文稿");
    case "sheet":
      return t("表格");
    case "archive":
      return t("压缩包");
    default:
      return t("文件");
  }
}

/** 类型 + 扩展名，例如 "表格 · XLSX"；未知类型回退到 MIME。 */
export function typeLabel(item: FileItem): string {
  const kind = fileKind(item);
  const dot = item.name.lastIndexOf(".");
  const ext = dot > 0 ? item.name.slice(dot + 1).toUpperCase() : "";
  if (kind === "other") return ext ? ext : (item.mime ?? t("文件"));
  return ext ? `${kindLabel(kind)} · ${ext}` : kindLabel(kind);
}

export function FileInfo({
  item,
  onShare,
  onRename,
  showDownload = true,
}: {
  item: FileItem;
  onShare?: (item: FileItem) => void;
  onRename?: (item: FileItem) => void;
  showDownload?: boolean;
}) {
  const type = typeLabel(item);
  const size = formatSize(item.size);
  const modified = formatDate(item.modified);
  const created = formatDate(item.created);
  const hasActions = showDownload || onShare || onRename;
  const hasPath = !!item.path && item.path !== "/";
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">{t("类型")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={type} className="w-full" />
        </dd>
        <dt className="text-muted-foreground">{t("大小")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={size} className="w-full" />
        </dd>
        <dt className="text-muted-foreground">{t("修改时间")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={modified} className="w-full" />
        </dd>
        <dt className="text-muted-foreground">{t("创建时间")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={created} className="w-full" />
        </dd>
        {hasPath && (
          <>
            <dt className="text-muted-foreground">{t("路径")}</dt>
            <dd className="min-w-0">
              <TruncatedText text={item.path!} className="w-full" />
            </dd>
          </>
        )}
        {hasActions && (
          <>
            <dt className="text-muted-foreground">{t("操作")}</dt>
            <dd className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {showDownload && (
                  <a
                    href={withQuery(item.url!, "dl", "1")}
                    className="cursor-pointer text-xs font-normal text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                  >
                    {t("下载")}
                  </a>
                )}
                {onShare && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs font-normal text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                    onClick={() => onShare(item)}
                  >
                    {t("分享")}
                  </button>
                )}
                {onRename && (
                  <button
                    type="button"
                    className="cursor-pointer text-xs font-normal text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
                    onClick={() => onRename(item)}
                  >
                    {t("重命名")}
                  </button>
                )}
              </div>
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

export function PreviewBody({ item }: { item: FileItem }) {
  if (!item.url) return <p className="py-10 text-center text-sm text-muted-foreground">{t("该文件类型暂不支持预览")}</p>;
  const raw = item.url;
  // Header-sensitive types always go through the Worker: fetch() needs same-origin/CORS,
  // and iframes turn into downloads when the upstream sends Content-Disposition: attachment.
  const proxied = withQuery(raw, "proxy", "1");
  const kind = fileKind(item);
  switch (kind) {
    case "image":
    case "video":
    case "audio":
      return <MediaPreview key={raw} kind={kind} name={item.name} url={raw} thumb={item.thumb} />;
    case "pdf":
      return <iframe src={proxied} title={item.name} className="h-[var(--preview-max-h)] w-full rounded-lg border" />;
    case "docx":
      return <DocxPreview key={raw} url={proxied} size={item.size} />;
    case "pptx":
      return <PptxPreview key={raw} url={proxied} size={item.size} />;
    case "text":
      return isMarkdown(item) ? (
        <MarkdownPreview key={raw} url={proxied} size={item.size} />
      ) : (
        <TextPreview url={proxied} size={item.size} />
      );
    case "code":
      return <TextPreview url={proxied} size={item.size} />;
    case "sheet":
      return <SheetPreview url={proxied} size={item.size} />;
    case "archive":
      return <ArchivePreview key={raw} name={item.name} url={proxied} size={item.size} />;
    default:
      return <p className="py-10 text-center text-sm text-muted-foreground">{t("该文件类型暂不支持预览")}</p>;
  }
}

/** Starts the open transition from inside the portal, after its content is in the DOM. */
function PreviewOpenFlip({ origin, itemPath }: { origin: PreviewOrigin; itemPath: string }) {
  useLayoutEffect(() => {
    if (origin.itemPath !== itemPath) return;
    const stage = document.querySelector<HTMLElement>("[data-preview-image-stage]");
    playPreviewOpenFlip(origin, stage);
  }, [origin, itemPath]);
  return null;
}

export function PreviewDialog({
  item,
  origin,
  instantClose,
  onOpenChange,
  onShare,
  onRename,
}: {
  item: FileItem | null;
  origin?: PreviewOrigin | null;
  /** Skip the dialog's own exit animation while the shared-element layer handles it. */
  instantClose?: boolean;
  onOpenChange: (open: boolean) => void;
  onShare?: (item: FileItem) => void;
  onRename?: (item: FileItem, name: string) => Promise<FileItem | void>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const itemPath = item?.path ?? null;

  useEffect(() => {
    setEditing(false);
    setName(item?.name ?? "");
    setPending(false);
  }, [item?.path]);

  const trimmed = name.trim();
  const invalid = !trimmed || /[/\\]/.test(trimmed);
  const changed = !!item && trimmed !== item.name;

  const cancel = () => {
    setEditing(false);
    setName(item?.name ?? "");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!item || !onRename || invalid || pending) return;
    if (!changed) {
      cancel();
      return;
    }
    setPending(true);
    try {
      await onRename(item, trimmed);
      setEditing(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={!!item} onOpenChange={onOpenChange}>
      <DialogContent
        disableCloseAnimation={instantClose}
        className="grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] max-h-[calc(100dvh-2rem)] overflow-hidden sm:max-h-[calc(100dvh-4rem)] sm:max-w-4xl"
      >
        {origin && itemPath && <PreviewOpenFlip origin={origin} itemPath={itemPath} />}
        {item?.url && (
          <>
            <DialogHeader className="gap-0 pr-8">
              {editing ? (
                <>
                  <DialogTitle className="sr-only">{t("重命名")}</DialogTitle>
                  <form className="flex min-w-0 items-center gap-1" onSubmit={submit}>
                    <Input
                      autoFocus
                      value={name}
                      disabled={pending}
                      aria-label={t("重命名")}
                      aria-invalid={name !== "" && invalid}
                      onChange={(e) => setName(e.target.value)}
                      onFocus={(e) => {
                        const dot = e.target.value.lastIndexOf(".");
                        e.target.setSelectionRange(0, dot > 0 ? dot : e.target.value.length);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          cancel();
                        }
                      }}
                      className="h-8 min-w-0 font-medium"
                    />
                    <Button type="submit" variant="ghost" size="icon-sm" disabled={invalid || pending} aria-label={t("保存")}>
                      <Check />
                    </Button>
                    <Button type="button" variant="ghost" size="icon-sm" disabled={pending} onClick={cancel} aria-label={t("取消")}>
                      <X />
                    </Button>
                  </form>
                </>
              ) : (
                <DialogTitle className="min-w-0">
                  <TruncatedText text={item.name} preserveExtension className="w-full" />
                </DialogTitle>
              )}
              <DialogDescription className="sr-only">
                {typeLabel(item)} · {formatSize(item.size)}
              </DialogDescription>
            </DialogHeader>
            <FileInfo
              item={item}
              onShare={onShare}
              onRename={onRename && !item.mountPoint ? () => setEditing(true) : undefined}
            />
            <div className="min-h-0 min-w-0 overflow-auto [--preview-max-h:calc(100dvh-21rem)] sm:[--preview-max-h:calc(100dvh-19rem)]">
              <PreviewBody item={item} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
