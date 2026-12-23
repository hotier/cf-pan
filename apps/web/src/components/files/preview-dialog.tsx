import { useQuery } from "@tanstack/react-query";
import { Check, Download, Pencil, Share2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TruncatedText } from "@/components/ui/truncated-text";
import { errorMessage } from "@/lib/api";
import { fileKind, formatDate, formatSize, withQuery, type FileKind } from "@/lib/format";
import { MAX_COLS, MAX_ROWS, SpreadsheetError, parseSpreadsheet, type SpreadsheetData } from "@/lib/spreadsheet";
import type { FileItem } from "@/lib/types";
import { t } from "@/lib/i18n";

/** Text previews read at most this many bytes. */
const TEXT_LIMIT = 1024 * 1024;
/** Spreadsheets are parsed in the browser, so cap downloads at 20 MB. */
const SHEET_LIMIT = 20 * 1024 * 1024;

function sheetErrorText(e: unknown): string {
  const code = e instanceof SpreadsheetError ? e.code : "corrupt";
  if (code === "unsupported") return t("不支持的表格格式");
  if (code === "encrypted") return t("该表格文件已加密，无法预览");
  return t("该表格文件已损坏，无法解析");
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

/**
 * Images, audio and video usually work via a direct 302 to the upstream storage, which keeps
 * large media off the Worker. Only if that fails (upstream needs headers, serves a generic
 * content type, 302 itself…) retry once through the Worker proxy.
 */
function MediaPreview({ kind, name, url }: { kind: "image" | "video" | "audio"; name: string; url: string }) {
  const [attempt, setAttempt] = useState<"direct" | "proxy">("direct");
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="py-10 text-center text-sm text-muted-foreground">{t("预览加载失败")}</p>;
  const src = attempt === "direct" ? url : withQuery(url, "proxy", "1");
  const onError = () => {
    if (attempt === "direct") setAttempt("proxy");
    else setFailed(true);
  };
  switch (kind) {
    case "image":
      return <img src={src} alt={name} onError={onError} className="mx-auto max-h-[var(--preview-max-h)] max-w-full rounded-lg object-contain" />;
    case "video":
      return <video src={src} controls autoPlay onError={onError} className="max-h-[var(--preview-max-h)] w-full max-w-full rounded-lg bg-black object-contain" />;
    case "audio":
      return <audio src={src} controls autoPlay onError={onError} className="w-full" />;
  }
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
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-xs">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-1.5 sm:grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">{t("类型")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={type} className="block truncate" />
        </dd>
        <dt className="text-muted-foreground">{t("大小")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={size} className="block truncate" />
        </dd>
        <dt className="text-muted-foreground">{t("修改时间")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={modified} className="block truncate" />
        </dd>
        <dt className="text-muted-foreground">{t("创建时间")}</dt>
        <dd className="min-w-0">
          <TruncatedText text={created} className="block truncate" />
        </dd>
      </dl>
      {(item.path && item.path !== "/") || hasActions ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t pt-2.5">
          {item.path && item.path !== "/" && (
            <dl className="flex min-w-0 flex-1 items-baseline gap-x-4">
              <dt className="shrink-0 text-muted-foreground">{t("路径")}</dt>
              <dd className="min-w-0 flex-1">
                <TruncatedText text={item.path} className="block truncate" />
              </dd>
            </dl>
          )}
          {hasActions && (
            <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
              {showDownload && (
                <Button variant="outline" size="sm" asChild>
                  <a href={withQuery(item.url!, "dl", "1")}>
                    <Download /> {t("下载")}
                  </a>
                </Button>
              )}
              {onShare && (
                <Button variant="outline" size="sm" onClick={() => onShare(item)}>
                  <Share2 /> {t("分享")}
                </Button>
              )}
              {onRename && (
                <Button variant="outline" size="sm" onClick={() => onRename(item)}>
                  <Pencil /> {t("重命名")}
                </Button>
              )}
            </div>
          )}
        </div>
      ) : null}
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
      return <MediaPreview key={raw} kind={kind} name={item.name} url={raw} />;
    case "pdf":
      return <iframe src={proxied} title={item.name} className="h-[var(--preview-max-h)] w-full rounded-lg border" />;
    case "text":
    case "code":
      return <TextPreview url={proxied} size={item.size} />;
    case "sheet":
      return <SheetPreview url={proxied} size={item.size} />;
    default:
      return <p className="py-10 text-center text-sm text-muted-foreground">{t("该文件类型暂不支持预览")}</p>;
  }
}

export function PreviewDialog({
  item,
  onOpenChange,
  onShare,
  onRename,
}: {
  item: FileItem | null;
  onOpenChange: (open: boolean) => void;
  onShare?: (item: FileItem) => void;
  onRename?: (item: FileItem, name: string) => Promise<FileItem | void>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);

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
      <DialogContent className="grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] max-h-[calc(100dvh-2rem)] overflow-hidden sm:max-h-[calc(100dvh-4rem)] sm:max-w-4xl">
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
                <DialogTitle className="min-w-0 truncate">{item.name}</DialogTitle>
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
