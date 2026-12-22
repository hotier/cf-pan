import { Link, Navigate, Outlet, createBrowserRouter, useRouteError } from "react-router";
import { AppLayout, RequireAdmin } from "@/components/app-layout";
import { Button } from "@/components/ui/button";
import { AuthProvider } from "@/hooks/use-auth";
import { isChunkLoadError, reloadOnce } from "@/lib/chunk-error";
import { t } from "@/lib/i18n";
import { FilesPage } from "@/pages/files";
import { LoginPage } from "@/pages/login";
import { SetupPage } from "@/pages/setup";

function Root() {
  return (
    <AuthProvider>
      <Outlet />
    </AuthProvider>
  );
}

function NotFound() {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-3">
      <p className="text-4xl font-semibold">404</p>
      <p className="text-muted-foreground">{t("页面不存在")}</p>
      <Button variant="outline" asChild>
        <Link to="/files">{t("返回首页")}</Link>
      </Button>
    </div>
  );
}

/** Lazy route loader that recovers from stale chunks after a deployment by reloading once. */
function lazyPage<T>(loader: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await loader();
    } catch (err) {
      if (isChunkLoadError(err) && reloadOnce()) {
        window.location.reload();
        return await new Promise<T>(() => {});
      }
      throw err;
    }
  };
}

function RouteError() {
  const error = useRouteError();
  const message = error instanceof Error ? error.message : "";
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-xl font-semibold">{t("页面加载失败")}</p>
      <p className="max-w-md text-sm text-muted-foreground">{t("应用可能刚刚更新或网络异常，请刷新页面重试。")}</p>
      {message && <p className="max-w-md break-all text-xs text-muted-foreground/70">{message}</p>}
      <div className="flex gap-2">
        <Button onClick={() => window.location.reload()}>{t("刷新页面")}</Button>
        <Button variant="outline" asChild>
          <a href="/files">{t("返回首页")}</a>
        </Button>
      </div>
    </div>
  );
}

export const router = createBrowserRouter([
  {
    element: <Root />,
    errorElement: <RouteError />,
    children: [
      { path: "/setup", element: <SetupPage /> },
      { path: "/login", element: <LoginPage /> },
      { path: "/s/:id", lazy: lazyPage(() => import("@/pages/share-view").then((m) => ({ Component: m.ShareViewPage }))) },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Navigate to="/files" replace /> },
          { path: "/files/*", element: <FilesPage /> },
          { path: "/shares", lazy: lazyPage(() => import("@/pages/shares").then((m) => ({ Component: m.SharesPage }))) },
          { path: "/s3-keys", lazy: lazyPage(() => import("@/pages/s3-keys").then((m) => ({ Component: m.S3KeysPage }))) },
          {
            path: "/admin",
            element: <RequireAdmin />,
            children: [
              { index: true, element: <Navigate to="/admin/mounts" replace /> },
              { path: "mounts", lazy: lazyPage(() => import("@/pages/admin/mounts").then((m) => ({ Component: m.MountsPage }))) },
              { path: "users", lazy: lazyPage(() => import("@/pages/admin/users").then((m) => ({ Component: m.UsersPage }))) },
              { path: "settings", lazy: lazyPage(() => import("@/pages/admin/settings").then((m) => ({ Component: m.SettingsPage }))) },
            ],
          },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);
