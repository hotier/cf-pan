import { Cloud } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/utils";

interface SiteLogoProps {
  /** Explicit logo URL (e.g. an unsaved settings preview). Omit to use the public site config. */
  src?: string;
  className?: string;
  iconClassName?: string;
}

/** Configured site logo image, or the built-in cloud mark when none is set. */
export function SiteLogo({ src, className, iconClassName }: SiteLogoProps) {
  const { info } = useAuth();
  const logo = (src !== undefined ? src : info?.siteLogo)?.trim();
  if (logo) {
    return (
      <span className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-lg", className)}>
        <img src={logo} alt="" className="size-full object-contain" decoding="async" />
      </span>
    );
  }
  return (
    <div className={cn("flex shrink-0 items-center justify-center rounded-lg bg-orange-500 text-white", className)}>
      <Cloud className={cn("size-4", iconClassName)} />
    </div>
  );
}
