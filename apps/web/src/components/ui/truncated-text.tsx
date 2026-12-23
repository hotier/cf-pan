import { useEffect, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type TruncatedTextProps = {
  text: string;
  /** Classes for the outer box: width/layout, typography and color. */
  className?: string;
  /** Maximum number of lines to show. Defaults to 1. */
  lines?: number;
  /** Keep the trailing file extension visible, e.g. ".pdf". */
  preserveExtension?: boolean;
  side?: "top" | "right" | "bottom" | "left";
};

function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

/** Keep both ends and collapse the middle: "很长的文件名…最终版". */
function middleTruncate(text: string, kept: number): string {
  if (kept <= 0) return "…";
  const head = Math.ceil(kept * 0.6);
  const tail = kept - head;
  return `${text.slice(0, head)}…${tail > 0 ? text.slice(text.length - tail) : ""}`;
}

function findFitted(text: string, fits: (candidate: string) => boolean): string {
  if (fits(text)) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(middleTruncate(text, mid))) lo = mid;
    else hi = mid - 1;
  }
  return middleTruncate(text, lo);
}

/** Middle-truncated text that shows a tooltip only when it is actually truncated. */
export function TruncatedText({
  text,
  className,
  lines = 1,
  preserveExtension = false,
  side = "top",
}: TruncatedTextProps) {
  const { stem, ext } = preserveExtension ? splitExtension(text) : { stem: text, ext: "" };
  const boxRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [display, setDisplay] = useState({ stem, truncated: false });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const box = boxRef.current;
    const mirror = measureRef.current;
    if (!box || !mirror) return;

    const fit = () => {
      const width = box.getBoundingClientRect().width;
      if (width <= 0) return;
      mirror.style.width = lines > 1 ? `${width}px` : "";
      const lineHeight = lines > 1 ? parseFloat(getComputedStyle(mirror).lineHeight) || 16 : 0;
      const maxHeight = lineHeight * lines + 0.5;

      const fits = (candidate: string) => {
        mirror.replaceChildren(document.createTextNode(candidate));
        if (ext) {
          const suffixEl = document.createElement("span");
          suffixEl.style.whiteSpace = "nowrap";
          suffixEl.textContent = ext;
          mirror.append(suffixEl);
        }
        if (lines > 1) return mirror.getBoundingClientRect().height <= maxHeight;
        return mirror.getBoundingClientRect().width <= width + 0.01;
      };

      const fitted = findFitted(stem, fits);
      const truncated = fitted !== stem;
      setDisplay((prev) => (prev.stem === fitted && prev.truncated === truncated ? prev : { stem: fitted, truncated }));
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => observer.disconnect();
  }, [stem, ext, lines]);

  return (
    <span ref={boxRef} className={cn("relative block min-w-0", className)}>
      <span
        ref={measureRef}
        aria-hidden="true"
        className={cn(
          "pointer-events-none invisible absolute top-0 left-0",
          lines > 1 ? "break-all" : "whitespace-nowrap",
        )}
      />
      <Tooltip open={display.truncated && open} onOpenChange={(next) => setOpen(display.truncated && next)}>
        <TooltipTrigger asChild>
          <span className={cn("block w-full overflow-hidden", lines > 1 ? "break-all" : "whitespace-nowrap")}>
            {display.stem}
            {ext && <span className="whitespace-nowrap">{ext}</span>}
          </span>
        </TooltipTrigger>
        <TooltipContent side={side} className="break-all">
          {text}
        </TooltipContent>
      </Tooltip>
    </span>
  );
}
