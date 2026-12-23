import { Cloud } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { LanguageToggle } from "@/components/language-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { TruncatedText } from "@/components/ui/truncated-text";
import { useAuth } from "@/hooks/use-auth";

/** Shared top bar used by the authenticated app shell and public share pages. */
export function SiteHeader({ showSidebarTrigger = false, children }: { showSidebarTrigger?: boolean; children?: ReactNode }) {
  const { info } = useAuth();
  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur">
      {showSidebarTrigger && <SidebarTrigger />}
      {!showSidebarTrigger && (
        <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-orange-500 text-white">
          <Cloud className="size-4" />
        </div>
      )}
      <Link to="/" className="min-w-0 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
        <TruncatedText text={info?.siteTitle || "cf-pan"} />
      </Link>
      <div className="ml-auto flex items-center gap-1">
        {children}
        <LanguageToggle />
        <ThemeToggle />
      </div>
    </header>
  );
}
