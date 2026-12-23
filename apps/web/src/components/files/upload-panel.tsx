import { CheckCircle2, ChevronDown, ChevronUp, CircleAlert, Loader2, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TruncatedText } from "@/components/ui/truncated-text";
import { formatSize } from "@/lib/format";
import { cancelUpload, clearFinishedUploads, useUploads, type UploadTask } from "@/lib/upload";
import { t } from "@/lib/i18n";

function StatusIcon({ task }: { task: UploadTask }) {
  switch (task.status) {
    case "done":
      return <CheckCircle2 className="size-4 text-emerald-500" />;
    case "error":
      return <CircleAlert className="size-4 text-destructive" />;
    case "uploading":
      return <Loader2 className="size-4 animate-spin text-muted-foreground" />;
    default:
      return null;
  }
}

function statusText(status: UploadTask["status"]): string {
  switch (status) {
    case "pending":
      return t("等待中");
    case "uploading":
      return t("上传中");
    case "done":
      return t("已完成");
    case "error":
      return t("失败");
    case "canceled":
      return t("已取消");
  }
}

/** Floating upload queue in the bottom-right corner. */
export function UploadPanel() {
  const tasks = useUploads();
  const [collapsed, setCollapsed] = useState(false);
  if (tasks.length === 0) return null;

  const active = tasks.filter((x) => x.status === "uploading" || x.status === "pending").length;

  return (
    <div className="fixed right-4 bottom-4 z-50 w-[min(24rem,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <span className="text-sm font-medium">{active > 0 ? t("正在上传 {count} 个文件", { count: active }) : t("上传完成")}</span>
        <div className="ml-auto flex items-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={collapsed ? t("展开") : t("收起")} onClick={() => setCollapsed(!collapsed)}>
                {collapsed ? <ChevronUp /> : <ChevronDown />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{collapsed ? t("展开") : t("收起")}</TooltipContent>
          </Tooltip>
          {active === 0 && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={t("关闭")} onClick={clearFinishedUploads}>
                  <X />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("关闭")}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
      {!collapsed && (
        <ScrollArea className="max-h-72">
          <ul className="divide-y">
            {tasks.map((task) => {
              const pct = task.file.size > 0 ? Math.min(100, Math.round((task.loaded / task.file.size) * 100)) : 100;
              return (
                <li key={task.id} className="grid min-w-0 grid-cols-1 gap-1.5 px-3 py-2">
                  <div className="flex items-center gap-2 text-sm">
                    <StatusIcon task={task} />
                    <TruncatedText text={task.file.name} preserveExtension className="min-w-0 flex-1" />
                    {(task.status === "pending" || task.status === "uploading") && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button variant="ghost" size="icon-xs" aria-label={t("取消")} onClick={() => cancelUpload(task.id)}>
                            <X />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{t("取消")}</TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                  {task.status === "uploading" && <Progress value={pct} className="h-1.5" />}
                  <div className="flex min-w-0 justify-between gap-2 text-xs text-muted-foreground">
                    {task.status === "error" ? (
                      <TruncatedText text={task.error ?? ""} className="min-w-0 flex-1 text-destructive" />
                    ) : (
                      <span className="min-w-0 flex-1">{statusText(task.status)}</span>
                    )}
                    <span className="shrink-0 tabular-nums">
                      {task.status === "uploading" ? `${formatSize(task.loaded)} / ` : ""}
                      {formatSize(task.file.size)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </div>
  );
}
