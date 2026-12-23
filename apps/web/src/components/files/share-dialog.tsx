import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TruncatedText } from "@/components/ui/truncated-text";
import { api, errorMessage } from "@/lib/api";
import { absoluteUrl } from "@/lib/format";
import type { FileItem, Share } from "@/lib/types";
import { t } from "@/lib/i18n";

const expiryOptions = (keepCurrent: boolean) => [
  ...(keepCurrent ? [{ value: "keep", label: t("保持当前有效期") }] : []),
  { value: "0", label: t("永久有效") },
  { value: String(3600), label: t("1 小时") },
  { value: String(86400), label: t("1 天") },
  { value: String(7 * 86400), label: t("{n} 天", { n: 7 }) },
  { value: String(30 * 86400), label: t("{n} 天", { n: 30 }) },
];

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomShareCode(length = 6) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

export const shareUrl = (id: string) => absoluteUrl(`/s/${encodeURIComponent(id)}`);

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check /> : <Copy />}
      {label ?? t("复制")}
    </Button>
  );
}

export function ShareDialog({
  item,
  share,
  onOpenChange,
}: {
  item?: FileItem | null;
  share?: Share | null;
  onOpenChange: (open: boolean) => void;
}) {
  const qc = useQueryClient();
  const editing = !!share;
  const open = !!item || !!share;
  const [password, setPassword] = useState("");
  const [expiry, setExpiry] = useState("0");
  const [created, setCreated] = useState<Share | null>(null);

  useEffect(() => {
    if (item || share) {
      setPassword(share?.password ?? "");
      setExpiry(share ? "keep" : "0");
      setCreated(null);
    }
  }, [item, share]);

  const mutation = useMutation({
    mutationFn: async (): Promise<Share> => {
      if (share) {
        const input: { password?: string | null; expiresIn?: number | null } = {};
        if (share.password !== null) input.password = password;
        else if (password) input.password = password;
        if (expiry !== "keep") input.expiresIn = Number(expiry);
        const res = await api.shares.update(share.id, input);
        return { ...share, hasPassword: res.hasPassword, expiresAt: res.expiresAt };
      }
      return api.shares.create(item!.path, password, Number(expiry) || undefined);
    },
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["shares"] });
      if (share) {
        toast.success(t("分享设置已更新"));
        onOpenChange(false);
      } else {
        setCreated(res);
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? t("编辑分享") : t("分享")}</DialogTitle>
          <DialogDescription className="min-w-0">
            <TruncatedText text={item?.name ?? share?.name ?? ""} preserveExtension className="w-full" />
          </DialogDescription>
        </DialogHeader>
        {created ? (
          <div className="grid gap-3">
            <Label>{t("分享链接")}</Label>
            <div className="flex gap-2">
              <Input readOnly value={shareUrl(created.id)} onFocus={(e) => e.target.select()} />
              <CopyButton text={created.hasPassword ? `${shareUrl(created.id)}  ${t("提取码: {password}", { password })}` : shareUrl(created.id)} />
            </div>
            {created.hasPassword && <p className="text-sm text-muted-foreground">{t("提取码：{password}", { password })}</p>}
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="share-pw">{t("提取码（可选）")}</Label>
              <div className="flex gap-2">
                <Input
                  id="share-pw"
                  placeholder={
                    editing && share.hasPassword && share.password === null
                      ? t("旧提取码无法回显，留空则保持不变")
                      : editing
                        ? t("留空则清除提取码")
                        : t("留空则无需密码")
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <Button type="button" variant="outline" className="shrink-0" onClick={() => setPassword(randomShareCode())}>
                  <RefreshCw /> {t("随机生成")}
                </Button>
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label>{t("有效期")}</Label>
              <Select value={expiry} onValueChange={setExpiry}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {expiryOptions(editing).map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
        <DialogFooter>
          {created ? (
            <Button onClick={() => onOpenChange(false)}>{t("完成")}</Button>
          ) : editing ? (
            <>
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => onOpenChange(false)}>
                {t("取消")}
              </Button>
              <Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
                {t("保存")}
              </Button>
            </>
          ) : (
            <Button disabled={mutation.isPending} onClick={() => mutation.mutate()}>
              {t("创建分享")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
