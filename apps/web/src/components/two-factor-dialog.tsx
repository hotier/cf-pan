import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ShieldCheck } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, errorMessage, tokenStore } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { t } from "@/lib/i18n";
import type { TwoFactorSetup } from "@/lib/types";

const statusKey = ["auth", "2fa"] as const;
const meKey = ["auth", "me"] as const;

type Step = "overview" | "setup" | "codes" | "disable" | "regenerate";

export function TwoFactorDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("overview");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);

  const status = useQuery({ queryKey: statusKey, queryFn: api.auth.twoFactor, enabled: open });

  useEffect(() => {
    if (!open) return;
    setStep("overview");
    setPassword("");
    setCode("");
    setSetup(null);
    setRecoveryCodes([]);
  }, [open]);

  const startSetup = useMutation({
    mutationFn: () => api.auth.setupTwoFactor(password),
    onSuccess: (data) => {
      setSetup(data);
      setStep("setup");
      setCode("");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const enable = useMutation({
    mutationFn: () => api.auth.enableTwoFactor(password, code),
    onSuccess: ({ token, recoveryCodes }) => {
      tokenStore.set(token);
      setRecoveryCodes(recoveryCodes);
      setStep("codes");
      setPassword("");
      setCode("");
      toast.success(t("已启用双因素认证"));
      void qc.invalidateQueries({ queryKey: statusKey });
      void qc.invalidateQueries({ queryKey: meKey });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const disable = useMutation({
    mutationFn: () => api.auth.disableTwoFactor(password, code),
    onSuccess: ({ token }) => {
      tokenStore.set(token);
      toast.success(t("已关闭双因素认证"));
      setPassword("");
      setCode("");
      setStep("overview");
      onOpenChange(false);
      void qc.invalidateQueries({ queryKey: statusKey });
      void qc.invalidateQueries({ queryKey: meKey });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const regenerate = useMutation({
    mutationFn: () => api.auth.regenerateRecoveryCodes(password, code),
    onSuccess: ({ recoveryCodes }) => {
      setRecoveryCodes(recoveryCodes);
      setStep("codes");
      setPassword("");
      setCode("");
      toast.success(t("恢复码已重新生成"));
      void qc.invalidateQueries({ queryKey: statusKey });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const enabled = !!status.data?.enabled;
  const remaining = status.data?.recoveryCodesRemaining ?? 0;

  const startOver = () => {
    setStep("overview");
    setPassword("");
    setCode("");
    setSetup(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5" /> {t("双因素认证")}
          </DialogTitle>
          <DialogDescription>
            {t("使用身份验证器应用（如 Google Authenticator、1Password、Microsoft Authenticator）保护你的账号。")}
          </DialogDescription>
        </DialogHeader>

        {step === "codes" ? (
          <>
            <div className="grid gap-3">
              <p className="text-sm">{t("请立即保存以下恢复码。每个恢复码只能使用一次，且不会再次显示。")}</p>
              <div className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/40 p-3 font-mono text-sm">
                {recoveryCodes.map((c) => (
                  <span key={c} className="text-center">
                    {c}
                  </span>
                ))}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() => copyText(recoveryCodes.join("\n"), t("恢复码已复制"))}
              >
                <Copy /> {t("复制全部")}
              </Button>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  setStep("overview");
                  setRecoveryCodes([]);
                  onOpenChange(false);
                }}
              >
                {t("我已保存")}
              </Button>
            </DialogFooter>
          </>
        ) : step === "setup" && setup ? (
          <>
            <div className="grid gap-4">
              <div className="flex flex-col items-center gap-2">
                <div className="rounded-lg bg-white p-3">
                  <QRCodeSVG value={setup.otpauthUri} size={192} marginSize={2} title={t("双因素认证二维码")} />
                </div>
                <p className="text-center text-xs text-muted-foreground">{t("用身份验证器应用扫描二维码")}</p>
              </div>
              <div className="grid gap-1.5">
                <Label>{t("无法扫描？手动输入密钥")}</Label>
                <div className="flex gap-2">
                  <Input readOnly value={setup.secret} className="font-mono text-xs" />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button type="button" variant="outline" size="sm" aria-label={t("复制密钥")} onClick={() => copyText(setup.secret, t("密钥已复制"))}>
                        <Copy />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{t("复制密钥")}</TooltipContent>
                  </Tooltip>
                </div>
              </div>
              <form
                id="two-factor-enable"
                onSubmit={(e) => {
                  e.preventDefault();
                  enable.mutate();
                }}
                className="grid gap-1.5"
              >
                <Label htmlFor="twofa-enable-code">{t("验证码")}</Label>
                <Input
                  id="twofa-enable-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </form>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={startOver}>
                {t("取消")}
              </Button>
              <Button type="submit" form="two-factor-enable" disabled={enable.isPending}>
                {t("启用")}
              </Button>
            </DialogFooter>
          </>
        ) : step === "disable" || step === "regenerate" ? (
          <form
            id="two-factor-confirm"
            onSubmit={(e) => {
              e.preventDefault();
              if (step === "disable") disable.mutate();
              else regenerate.mutate();
            }}
            className="grid gap-3"
          >
            <p className="text-sm text-muted-foreground">
              {step === "disable"
                ? t("关闭双因素认证会降低账号安全性，并注销其他设备的登录会话。")
                : t("重新生成后，旧的恢复码将全部失效。")}
            </p>
            <div className="grid gap-1.5">
              <Label htmlFor="twofa-pw">{t("当前密码")}</Label>
              <Input
                id="twofa-pw"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="twofa-code">{step === "regenerate" ? t("验证码") : t("验证码或恢复码")}</Label>
              <Input
                id="twofa-code"
                autoComplete="one-time-code"
                required
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={startOver}>
                {t("取消")}
              </Button>
              <Button type="submit" variant={step === "disable" ? "destructive" : "default"} disabled={disable.isPending || regenerate.isPending}>
                {step === "disable" ? t("关闭双因素认证") : t("重新生成恢复码")}
              </Button>
            </DialogFooter>
          </form>
        ) : status.isPending ? (
          <Skeleton className="h-28 w-full" />
        ) : status.error ? (
          <p className="text-sm text-destructive">{errorMessage(status.error)}</p>
        ) : enabled ? (
          <div className="grid gap-4">
            <div className="flex items-center gap-2">
              <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">{t("已启用")}</Badge>
              <span className="text-xs text-muted-foreground">{t("剩余 {count} 个恢复码", { count: remaining })}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setPassword("");
                  setCode("");
                  setStep("regenerate");
                }}
              >
                {t("重新生成恢复码")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setPassword("");
                  setCode("");
                  setStep("disable");
                }}
              >
                {t("关闭双因素认证")}
              </Button>
            </div>
          </div>
        ) : (
          <form
            id="two-factor-start"
            onSubmit={(e) => {
              e.preventDefault();
              startSetup.mutate();
            }}
            className="grid gap-3"
          >
            <p className="text-sm text-muted-foreground">{t("启用后，登录时除了密码还需要输入身份验证器生成的动态验证码。")}</p>
            <div className="grid gap-1.5">
              <Label htmlFor="twofa-setup-pw">{t("当前密码")}</Label>
              <Input
                id="twofa-setup-pw"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <Button type="submit" className="justify-self-start" disabled={startSetup.isPending}>
              {t("开始设置")}
            </Button>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
