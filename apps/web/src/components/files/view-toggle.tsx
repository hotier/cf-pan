import { LayoutGrid, List } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import type { ViewMode } from "./file-view";

export function ViewToggle({
  view,
  onChange,
  className,
}: {
  view: ViewMode;
  onChange: (view: ViewMode) => void;
  className?: string;
}) {
  const next = view === "list" ? "grid" : "list";
  const label = view === "list" ? t("切换到网格视图") : t("切换到列表视图");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant="outline"
          aria-label={label}
          className={cn(className)}
          onClick={() => onChange(next)}
        >
          <span className="relative size-4">
            <List
              className={cn(
                "absolute inset-0 transition-all duration-300 ease-out",
                view === "list" ? "scale-100 rotate-0 opacity-100" : "scale-50 -rotate-90 opacity-0",
              )}
            />
            <LayoutGrid
              className={cn(
                "absolute inset-0 transition-all duration-300 ease-out",
                view === "grid" ? "scale-100 rotate-0 opacity-100" : "scale-50 rotate-90 opacity-0",
              )}
            />
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
