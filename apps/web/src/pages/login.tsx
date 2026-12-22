import { useMutation } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { toast } from "sonner";
import { FullPageSpinner } from "@/components/full-page-spinner";
import { LanguageToggle } from "@/components/language-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { ApiError, api, errorMessage } from "@/lib/api";
import { t } from "@/lib/i18n";
import { AuthCard } from "./auth-card";

export function LoginPage() {
  const { info, user, loading, signIn } = useAuth();
  const navigate = useNavigate();
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [code, setCode] = useState("");

  const login = useMutation({
    mutationFn: ({ username, password }: { username: string; password: string }) => api.auth.login(username, password),
    onSuccess: (res) => {
      if ("challengeToken" in res) {
        setChallengeToken(res.challengeToken);
        setCode("");
        return;
      }
      signIn(res.token, res.user);
      navigate("/files", { replace: true });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const verify = useMutation({
    mutationFn: (submittedCode: string) => api.auth.verify2fa(challengeToken ?? "", submittedCode),
    onSuccess: ({ token, user, recoveryCodesRemaining }) => {
      if (recoveryCodesRemaining !== undefined) {
        toast.warning(t("已使用恢复码，剩余 {count} 个", { count: recoveryCodesRemaining }));
      }
      signIn(token, user);
      navigate("/files", { replace: true });
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      if (e instanceof ApiError && ["INVALID_CHALLENGE", "CHALLENGE_EXPIRED", "TOO_MANY_ATTEMPTS"].includes(e.code)) {
        setChallengeToken(null);
        setCode("");
      } else if (e instanceof ApiError && e.code === "INVALID_CODE") {
        setCode("");
      }
    },
  });

  if (loading) return <FullPageSpinner />;
  if (info && !info.initialized) return <Navigate to="/setup" replace />;
  if (user && user.role !== "guest") return <Navigate to="/files" replace />;

  if (challengeToken) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      verify.mutate(code.trim());
    };
    const onCodeChange = (value: string) => {
      setCode(value);
      const digits = value.trim();
      if (/^\d{6}$/.test(digits) && !verify.isPending) verify.mutate(digits);
    };
    return (
      <div className="relative flex min-h-svh items-center justify-center bg-muted/40 p-4">
        <div className="absolute top-3 right-3">
          <LanguageToggle />
          <ThemeToggle />
        </div>
        <Card className="w-full max-w-sm">
          <CardHeader>
            <div className="mb-2 flex size-10 items-center justify-center rounded-xl bg-orange-500 text-white">
              <ShieldCheck className="size-5" />
            </div>
            <CardTitle className="text-xl">{t("双因素验证")}</CardTitle>
            <CardDescription>{t("请输入身份验证器中的 6 位验证码，或输入一个恢复码")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form id="two-factor-form" onSubmit={submit} className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="two-factor-code">{t("验证码或恢复码")}</Label>
                <Input
                  id="two-factor-code"
                  autoComplete="one-time-code"
                  required
                  autoFocus
                  disabled={verify.isPending}
                  value={code}
                  onChange={(e) => onCodeChange(e.target.value)}
                />
              </div>
            </form>
          </CardContent>
          <CardFooter className="flex-col gap-3">
            <Button type="submit" form="two-factor-form" className="w-full" disabled={verify.isPending}>
              {t("验证")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full"
              onClick={() => {
                setChallengeToken(null);
                setCode("");
              }}
            >
              {t("返回上一步")}
            </Button>
          </CardFooter>
        </Card>
      </div>
    );
  }

  return (
    <AuthCard
      title={t("登录 {site}", { site: info?.siteTitle || "cf-pan" })}
      description={t("使用你的账号登录网盘")}
      submitLabel={t("登录")}
      pending={login.isPending}
      onSubmit={(username, password) => login.mutate({ username, password })}
      footer={
        info?.guestEnabled && (
          <Link to="/files" className="text-sm text-muted-foreground hover:underline">
            {t("以访客身份浏览")}
          </Link>
        )
      }
    />
  );
}
