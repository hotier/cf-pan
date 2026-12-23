import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Lock, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FileIcon } from "@/components/files/file-icon";
import { ShareDialog, shareUrl } from "@/components/files/share-dialog";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TruncatedText } from "@/components/ui/truncated-text";
import { useAuth } from "@/hooks/use-auth";
import { api, errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { Share } from "@/lib/types";

export function SharesPage() {
  const qc = useQueryClient();
  const { isAdmin } = useAuth();
  const [deleting, setDeleting] = useState<Share | null>(null);
  const [editing, setEditing] = useState<Share | null>(null);
  const { data, isPending, error } = useQuery({ queryKey: ["shares"], queryFn: api.shares.list });

  const remove = useMutation({
    mutationFn: (id: string) => api.shares.remove(id),
    onSuccess: () => {
      setDeleting(null);
      toast.success(t("分享已取消"));
      void qc.invalidateQueries({ queryKey: ["shares"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const now = Date.now();

  return (
    <>
      <PageHeader title={t("我的分享")} description={isAdmin ? t("管理员可查看全部用户的分享") : t("管理你创建的分享链接")} />
      {error ? (
        <p className="text-sm text-destructive">{errorMessage(error)}</p>
      ) : isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : data.length === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">{t("还没有分享。在文件列表中选择「分享」即可创建。")}</p>
      ) : (
        <div className="rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead>{t("文件")}</TableHead>
                <TableHead className="hidden w-28 lg:table-cell">{t("创建者")}</TableHead>
                <TableHead className="hidden w-36 xl:table-cell">{t("创建时间")}</TableHead>
                <TableHead className="hidden w-36 md:table-cell">{t("过期时间")}</TableHead>
                <TableHead className="w-24">{t("状态")}</TableHead>
                <TableHead className="hidden w-20 lg:table-cell">{t("访问次数")}</TableHead>
                <TableHead className="w-36" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((s) => {
                const expired = s.expiresAt !== null && s.expiresAt < now;
                return (
                  <TableRow key={s.id}>
                    <TableCell>
                      <div className="flex min-w-0 items-center gap-2">
                        <FileIcon item={s} className="size-5 shrink-0" />
                        <div className="min-w-0">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <TruncatedText text={s.name} className="block min-w-0 truncate font-medium" />
                            {s.hasPassword && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <Lock className="size-3.5 shrink-0 text-muted-foreground" />
                                </TooltipTrigger>
                                <TooltipContent>{t("需要提取码")}</TooltipContent>
                              </Tooltip>
                            )}
                          </div>
                          <TruncatedText text={s.path} className="block truncate text-xs text-muted-foreground" />
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground lg:table-cell">
                      <TruncatedText text={s.creator} className="block truncate" />
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground tabular-nums xl:table-cell">{formatDate(s.createdAt)}</TableCell>
                    <TableCell className="hidden text-muted-foreground tabular-nums md:table-cell">
                      {s.expiresAt ? formatDate(s.expiresAt) : t("永久")}
                    </TableCell>
                    <TableCell>
                      {expired ? (
                        <Badge variant="destructive">{t("已过期")}</Badge>
                      ) : (
                        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">{t("正常")}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="hidden tabular-nums lg:table-cell">{s.views}</TableCell>
                    <TableCell className="text-right">
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("复制链接")}
                            onClick={() => navigator.clipboard.writeText(shareUrl(s.id)).then(() => toast.success(t("链接已复制")))}
                          >
                            <Copy />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("复制链接")}</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={t("打开")} asChild>
                            <a href={shareUrl(s.id)} target="_blank" rel="noreferrer">
                              <ExternalLink />
                            </a>
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("打开")}</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={t("编辑分享")} onClick={() => setEditing(s)}>
                            <Pencil />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("编辑分享")}</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={t("取消分享")} className="text-destructive" onClick={() => setDeleting(s)}>
                            <Trash2 />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("取消分享")}</TooltipContent>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <ShareDialog share={editing} onOpenChange={(o) => !o && setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        title={t("取消分享？")}
        description={t("「{name}」的分享链接将立即失效。", { name: deleting?.name ?? "" })}
        confirmLabel={t("取消分享")}
        pending={remove.isPending}
        onOpenChange={(o) => !o && setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </>
  );
}
