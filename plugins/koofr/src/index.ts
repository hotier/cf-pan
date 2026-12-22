/**
 * Koofr (koofr.eu) over its WebDAV endpoint: `https://app.koofr.net/dav/<mount>/`.
 *
 * Koofr exposes the user's own storage as the mount "Koofr", and every connected
 * external account (Dropbox, Google Drive, OneDrive…) as a further mount under /dav/.
 * Third-party access needs an app password (Koofr → Preferences → Password → App passwords);
 * the normal account password is rejected. White-label Koofr deployments such as
 * Digi Storage use the same API on another host.
 *
 * Downloads need the Authorization header, so links are always proxied by the host.
 */
import { DriverError, defineDriver } from "@cf-pan/sdk";
import { createWebdav } from "@cf-pan/driver-webdav";

interface Config {
  provider: "koofr" | "digistorage" | "other";
  endpoint: string;
  email: string;
  password: string;
  mount: string;
  rootPath: string;
}

const ENDPOINTS: Record<string, string> = {
  koofr: "https://app.koofr.net",
  digistorage: "https://storage.rcs-rds.ro",
};

export default defineDriver<Config>({
  manifest: {
    name: "koofr",
    displayName: "Koofr",
    version: "1.0.0",
    sdk: 1,
    description: "Koofr cloud storage (and Digi Storage) over WebDAV, including connected Dropbox / Google Drive / OneDrive accounts.",
    homepage: "https://koofr.eu",
    capabilities: { mkdir: true, rename: true, move: true, copy: true, remove: true, upload: true, range: true },
    defaultDownloadMode: "proxy",
    config: [
      {
        key: "provider",
        label: "Provider",
        type: "select",
        default: "koofr",
        options: [
          { label: "Koofr (app.koofr.net)", value: "koofr" },
          { label: "Digi Storage (storage.rcs-rds.ro)", value: "digistorage" },
          { label: "Other Koofr-compatible server", value: "other" },
        ],
      },
      { key: "endpoint", label: "Server URL", type: "url", placeholder: "https://app.koofr.net", help: "Only used when Provider is \"Other\"." },
      { key: "email", label: "Email", type: "string", required: true },
      {
        key: "password",
        label: "App password",
        type: "password",
        required: true,
        help: "Create one in [Koofr → Preferences → Password → App passwords](https://app.koofr.net/app/admin/preferences/password). Your login password will not work.",
      },
      {
        key: "mount",
        label: "Koofr mount",
        type: "string",
        default: "Koofr",
        help: "`Koofr` is your own storage. Connected accounts appear under their own names, e.g. `Dropbox` or `Google Drive`.",
      },
      { key: "rootPath", label: "Root path", type: "string", default: "/", help: "Folder inside the Koofr mount to use as the mount root." },
    ],
  },

  create(ctx) {
    const c = ctx.config;
    const base = c.provider === "other" ? c.endpoint : ENDPOINTS[c.provider ?? "koofr"];
    if (!base) throw new DriverError("INVALID_CONFIG", "Server URL is required when Provider is \"Other\"");
    if (!c.email || !c.password) throw new DriverError("INVALID_CONFIG", "email and app password are required");
    const mount = (c.mount || "Koofr").replace(/^\/+|\/+$/g, "");
    const url = `${base.replace(/\/+$/, "")}/dav/${mount.split("/").map(encodeURIComponent).join("/")}/`;
    const dav = createWebdav(ctx, { url, username: c.email, password: c.password, rootPath: c.rootPath });

    return {
      ...dav,
      async init() {
        try {
          const root = await dav.get!("/");
          if (!root) throw new DriverError("NOT_FOUND", `Koofr mount "${mount}" or root path "${c.rootPath ?? "/"}" not found`);
        } catch (err) {
          if (err instanceof DriverError && err.code === "UNAUTHORIZED") {
            throw new DriverError("UNAUTHORIZED", "Koofr rejected the credentials. Use an app password, not your login password.");
          }
          throw err;
        }
      },
    };
  },
});
