import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Clock, Download, FolderOpen, Lock, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { FileAction } from "@/components/files/actions";
import { FileIcon } from "@/components/files/file-icon";
import { FileView, sortItems, type SortState, type ViewMode } from "@/components/files/file-view";
import { ViewToggle } from "@/components/files/view-toggle";
import { PathBreadcrumb } from "@/components/files/path-breadcrumb";
import { FileInfo, PreviewBody } from "@/components/files/preview-dialog";
import { SiteHeader } from "@/components/site-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TruncatedText } from "@/components/ui/truncated-text";
import { ApiError, api, errorMessage } from "@/lib/api";
import { fileKind, formatDate, withQuery } from "@/lib/format";
import { createPreviewOrigin, playPreviewOpenFlip, playPreviewReturnFlip, type PreviewOrigin } from "@/lib/preview-transition";
import { t } from "@/lib/i18n";
import type { FileItem } from "@/lib/types";

const pwKey = (id: string) => `cf-pan-share-pw:${id}`;

function StatusCard({
  icon,
  iconClassName,
  title,
  description,
}: {
  icon: React.ReactNode;
  iconClassName?: string;
  title: string;
  description?: string;
}) {
  return (
    <div className="mx-auto mt-16 flex w-full max-w-md flex-col items-center rounded-2xl border bg-card px-6 py-10 text-center shadow-sm sm:mt-24">
      <div className={`mb-4 flex size-14 items-center justify-center rounded-2xl ${iconClassName ?? "bg-muted text-muted-foreground"}`}>
        {icon}
      </div>
      <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
      {description && <p className="mt-2 max-w-xs text-sm leading-relaxed text-muted-foreground">{description}</p>}
      <Button asChild variant="outline" className="mt-6">
        <Link to="/">{t("返回首页")}</Link>
      </Button>
    </div>
  );
}

function PasswordCard({ wrong, onSubmit }: { wrong: boolean; onSubmit: (pw: string) => void }) {
  const [pw, setPw] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit(pw);
  };
  return (
    <Card className="mx-auto mt-16 w-full max-w-sm rounded-2xl shadow-sm sm:mt-24">
      <CardHeader className="px-6 pt-6">
        <div className="flex items-center gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-orange-500/10 text-orange-600 dark:text-orange-400">
            <Lock className="size-6" />
          </div>
          <div className="min-w-0">
            <CardTitle className="text-lg font-semibold">{t("请输入提取码")}</CardTitle>
          </div>
        </div>
      </CardHeader>
      <CardContent className="px-6 pb-2">
        <form id="share-pw" onSubmit={submit} className="grid gap-2">
          <Label htmlFor="share-password" className="sr-only">
            {t("提取码")}
          </Label>
          <Input
            id="share-password"
            autoFocus
            autoComplete="off"
            className="h-10"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            aria-invalid={wrong}
            placeholder={t("提取码")}
          />
          {wrong && (
            <p className="flex items-center gap-1.5 text-sm text-destructive">
              <TriangleAlert className="size-4 shrink-0" />
              {t("提取码错误")}
            </p>
          )}
        </form>
      </CardContent>
      <CardFooter className="px-6 py-4">
        <Button type="submit" form="share-pw" className="h-10 w-full" disabled={!pw}>
          {t("访问")}
        </Button>
      </CardFooter>
    </Card>
  );
}

function ExpiryBadge({ expiresAt }: { expiresAt: number }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
      <Clock className="size-3.5" />
      {t("有效期至 {date}", { date: formatDate(expiresAt) })}
    </span>
  );
}

function SharedFilePreview({ item, expiresAt, onBack }: { item: FileItem; expiresAt?: number | null; onBack?: () => void }) {
  return (
    <div className="space-y-4 [--preview-max-h:calc(100svh-21rem)] sm:[--preview-max-h:calc(100svh-19rem)]">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {onBack && (
          <Button variant="outline" size="sm" className="shrink-0" onClick={onBack}>
            <ArrowLeft /> {t("返回")}
          </Button>
        )}
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted/60 ring-1 ring-foreground/5">
            <FileIcon item={item} className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="min-w-0 text-lg font-semibold tracking-tight">
                <TruncatedText text={item.name} preserveExtension className="w-full" />
              </h1>
              {expiresAt && <ExpiryBadge expiresAt={expiresAt} />}
            </div>
          </div>
        </div>
        {item.url && (
          <Button asChild className="shrink-0">
            <a href={withQuery(item.url, "dl", "1")}>
              <Download /> {t("下载")}
            </a>
          </Button>
        )}
      </div>
      <FileInfo item={item} showDownload={false} />
      <div className="min-w-0 rounded-2xl border bg-card p-3 shadow-sm sm:p-4">
        <PreviewBody item={item} />
      </div>
    </div>
  );
}

function LoadingPreview() {
  return (
    <div className="space-y-4 [--preview-max-h:calc(100svh-21rem)] sm:[--preview-max-h:calc(100svh-19rem)]">
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2">
          <Skeleton className="h-5 w-2/5 max-w-64" />
          <Skeleton className="h-3 w-24" />
        </div>
        <Skeleton className="h-9 w-20 shrink-0 rounded-md" />
      </div>
      <div className="rounded-lg border bg-muted/40 px-3 py-2.5">
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          <Skeleton className="h-3 w-10" />
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-3 w-8" />
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-3 w-12" />
          <Skeleton className="h-3 w-16" />
        </div>
      </div>
      <div className="rounded-2xl border bg-card p-3 shadow-sm sm:p-4">
        <Skeleton className="h-[min(60vh,var(--preview-max-h))] w-full rounded-lg" />
      </div>
    </div>
  );
}

/** Public page for a share link: /s/:id?path=/sub */
export function ShareViewPage() {
  const { id = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const path = search.get("path") || "/";
  const [password, setPassword] = useState(() => sessionStorage.getItem(pwKey(id)) ?? "");
  const [view, setView] = useState<ViewMode>("list");
  const [sort, setSort] = useState<SortState>({ key: "name", desc: false });
  const [previewOrigin, setPreviewOrigin] = useState<PreviewOrigin | null>(null);
  const fileParam = search.get("file");

  const q = useQuery({
    queryKey: ["share", id, path, password],
    queryFn: () => api.shares.view(id, path, password || undefined),
    retry: false,
  });
  const items = useMemo(() => (q.data?.items ? sortItems(q.data.items, sort) : undefined), [q.data, sort]);
  const previewItem = fileParam ? items?.find((item) => item.path === fileParam && !item.isDir) : undefined;
  const previewPath = previewItem?.path;
  const previewOriginRef = useRef(previewOrigin);
  previewOriginRef.current = previewOrigin;

  useEffect(() => {
    if (!previewPath) {
      setPreviewOrigin(null);
      return;
    }
    const captured = previewOriginRef.current;
    if (!captured || captured.itemPath !== previewPath) return;
    const frame = requestAnimationFrame(() => {
      const stage = document.querySelector<HTMLElement>("[data-preview-image-stage]");
      playPreviewOpenFlip(captured, stage);
    });
    return () => cancelAnimationFrame(frame);
  }, [previewPath]);

  const code = q.error instanceof ApiError ? q.error.code : undefined;
  const goto = (p: string) => setSearch(p === "/" ? {} : { path: p });
  const open = (item: FileItem, source?: HTMLElement | null) => {
    if (item.isDir) return goto(item.path);
    if (!item.url) return;
    setPreviewOrigin(fileKind(item) === "image" ? createPreviewOrigin(item.path, source) : null);
    const next = new URLSearchParams(search);
    next.set("file", item.path);
    setSearch(next);
  };
  const closePreview = () => {
    playPreviewReturnFlip(previewOrigin);
    setPreviewOrigin(null);
    const next = new URLSearchParams(search);
    next.delete("file");
    setSearch(next);
  };
  const actionsFor = (item: FileItem): FileAction[] =>
    item.isDir || !item.url
      ? []
      : [
          { key: "download", label: t("下载"), icon: <Download />, onSelect: () => (window.location.href = withQuery(item.url!, "dl", "1")) },
        ];

  let body: React.ReactNode;
  if (code === "PASSWORD_REQUIRED" || code === "WRONG_PASSWORD") {
    body = (
      <PasswordCard
        wrong={code === "WRONG_PASSWORD"}
        onSubmit={(pw) => {
          sessionStorage.setItem(pwKey(id), pw);
          setPassword(pw);
        }}
      />
    );
  } else if (q.error) {
    body =
      code === "EXPIRED" ? (
        <StatusCard
          icon={<Clock className="size-7" />}
          iconClassName="bg-amber-500/10 text-amber-600 dark:text-amber-400"
          title={t("分享已过期")}
          description={t("此分享链接已过期，请联系分享者获取新的链接。")}
        />
      ) : code === "NOT_FOUND" ? (
        <StatusCard
          icon={<TriangleAlert className="size-7" />}
          title={t("分享不存在或已被取消")}
          description={t("请确认链接是否完整，或联系分享者重新获取。")}
        />
      ) : (
        <StatusCard
          icon={<TriangleAlert className="size-7" />}
          iconClassName="bg-destructive/10 text-destructive"
          title={t("无法访问该分享")}
          description={errorMessage(q.error)}
        />
      );
  } else if (q.isPending) {
    body = <LoadingPreview />;
  } else if (q.data.item && !q.data.share.isDir) {
    body = <SharedFilePreview item={q.data.item} expiresAt={q.data.share.expiresAt} />;
  } else {
    body = previewItem ? (
      <SharedFilePreview item={previewItem} expiresAt={q.data.share.expiresAt} onBack={closePreview} />
    ) : (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2.5 shadow-sm">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-orange-500/10 text-orange-600 dark:text-orange-400">
            <FolderOpen className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <PathBreadcrumb
              path={path}
              rootLabel={q.data.share.name}
              rootBadge={q.data.share.expiresAt ? <ExpiryBadge expiresAt={q.data.share.expiresAt} /> : undefined}
              onNavigate={goto}
            />
          </div>
          <ViewToggle view={view} onChange={setView} className="ml-auto" />
        </div>
        <div className={view === "list" ? "overflow-hidden rounded-xl border bg-card shadow-sm" : ""}>
          <FileView items={items} loading={false} view={view} sort={sort} onSortChange={setSort} onOpen={open} actionsFor={actionsFor} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-svh bg-muted/30">
      <SiteHeader />
      <main className="mx-auto w-full max-w-5xl px-4 py-6 md:px-6 md:py-8">{body}</main>
    </div>
  );
}
