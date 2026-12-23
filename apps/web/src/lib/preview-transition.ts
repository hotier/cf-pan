/**
 * Lightweight shared-element transition for image previews.
 *
 * A clone of the grid thumbnail flies from the clicked card to the preview stage
 * (and back on close). The real preview keeps its own decode + opacity crossfade,
 * so this layer never blocks loading and simply stays out of the way when motion is
 * reduced or the endpoints aren't measurable.
 */

export interface FlipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PreviewOrigin {
  id: number;
  itemPath: string;
  rect: FlipRect;
  src: string;
  /** Intrinsic width / height of the thumbnail, used to land on the contained image bounds. */
  aspect: number | null;
  /** The grid thumbnail; stays mounted under the preview dialog and moves with sorting. */
  element: HTMLElement | null;
}

const ENTER_MS = 340;
const LEAVE_MS = 300;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const IMAGE_SELECTOR = "[data-preview-image-main]";
const THUMB_SELECTOR = "[data-preview-image-thumb]";
const STAGE_SELECTOR = "[data-preview-image-stage]";

let nextOriginId = 1;
let activeCleanup: (() => void) | null = null;
const preloadedImages = new Set<string>();
const pendingPreloads = new Map<string, number>();

function canAnimate(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function toRect(rect: DOMRect): FlipRect {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function isUsableRect(rect: FlipRect): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 1 &&
    rect.height > 1
  );
}

function intersectsViewport(rect: FlipRect): boolean {
  return (
    isUsableRect(rect) &&
    rect.left < window.innerWidth &&
    rect.left + rect.width > 0 &&
    rect.top < window.innerHeight &&
    rect.top + rect.height > 0
  );
}

export function rectOf(el: Element): FlipRect {
  return toRect(el.getBoundingClientRect());
}

function imageAspect(img: HTMLImageElement | null | undefined): number | null {
  if (!img || !img.naturalWidth || !img.naturalHeight) return null;
  return img.naturalWidth / img.naturalHeight;
}

/** The area inside a box's border, following any ancestor scale animation. */
function innerRectOf(el: HTMLElement, outer: FlipRect): FlipRect {
  const sx = el.offsetWidth ? outer.width / el.offsetWidth : 1;
  const sy = el.offsetHeight ? outer.height / el.offsetHeight : 1;
  return {
    left: outer.left + el.clientLeft * sx,
    top: outer.top + el.clientTop * sy,
    width: el.clientWidth * sx,
    height: el.clientHeight * sy,
  };
}

/** Bounds of an image with `aspect` rendered with object-contain inside `box`. */
function containRect(box: FlipRect, aspect: number): FlipRect {
  const boxAspect = box.width / box.height;
  if (aspect >= boxAspect) {
    const height = box.width / aspect;
    return { left: box.left, top: box.top + (box.height - height) / 2, width: box.width, height };
  }
  const width = box.height * aspect;
  return { left: box.left + (box.width - width) / 2, top: box.top, width, height: box.height };
}

/** Capture the clicked grid thumbnail as the source of a preview transition. */
export function createPreviewOrigin(itemPath: string, source?: HTMLElement | null): PreviewOrigin | null {
  if (!source) return null;
  const img = source instanceof HTMLImageElement ? source : source.querySelector<HTMLImageElement>("img");
  if (!img) return null;
  const rect = rectOf(img);
  const src = img.currentSrc || img.src;
  if (!isUsableRect(rect) || !src) return null;
  return { id: nextOriginId++, itemPath, rect, src, aspect: imageAspect(img), element: img };
}

/**
 * Final on-screen rect of `child`, even while the dialog's own zoom-in animation is
 * still running. Scaling happens around the dialog center, so undo it via the
 * rendered/offset size ratio.
 */
function finalRectOf(child: Element, transformedAncestor?: Element | null): FlipRect {
  const rect = rectOf(child);
  const ancestor = transformedAncestor ?? child.closest<HTMLElement>('[data-slot="dialog-content"]');
  if (!ancestor || !(ancestor instanceof HTMLElement)) return rect;
  const outer = rectOf(ancestor);
  const ow = ancestor.offsetWidth;
  const oh = ancestor.offsetHeight;
  if (!ow || !oh) return rect;
  const sx = outer.width / ow;
  const sy = outer.height / oh;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return rect;
  if (Math.abs(sx - 1) < 0.002 && Math.abs(sy - 1) < 0.002) return rect;
  const cx = outer.left + outer.width / 2;
  const cy = outer.top + outer.height / 2;
  return {
    left: cx + (rect.left - cx) / sx,
    top: cy + (rect.top - cy) / sy,
    width: rect.width / sx,
    height: rect.height / sy,
  };
}

function cancelActiveFlip() {
  activeCleanup?.();
  activeCleanup = null;
}

interface CoverTargets {
  find: () => HTMLElement[];
  /** Watch for the target mounting later (public share grid remounts after closing). */
  watch?: boolean;
}

function gridThumbFor(itemPath: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>("[data-preview-thumb]");
  for (const node of nodes) {
    if (node.dataset.previewThumb === itemPath && node.isConnected) return node;
  }
  return null;
}

/** Hide image layers while the clone is in flight, and restore them synchronously on arrival. */
function hideCoverTargets(targets: CoverTargets): () => void {
  const hidden = new Map<HTMLElement, { opacity: string; transition: string }>();
  const hide = (el: HTMLElement) => {
    if (hidden.has(el)) return;
    hidden.set(el, { opacity: el.style.opacity, transition: el.style.transition });
    el.style.transition = "none";
    el.style.opacity = "0";
  };
  for (const el of targets.find()) hide(el);

  let observer: MutationObserver | null = null;
  if (targets.watch) {
    observer = new MutationObserver(() => {
      if (hidden.size === 0) {
        for (const el of targets.find()) hide(el);
      }
      if (hidden.size > 0) observer?.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  return () => {
    observer?.disconnect();
    for (const [el, saved] of hidden) {
      // Commit the reveal before restoring the class transition, so the handoff is instant.
      el.style.transition = "none";
      el.style.opacity = saved.opacity;
      void el.offsetWidth;
      el.style.transition = saved.transition;
    }
  };
}

interface FlipController {
  /** Smoothly redirect an in-flight clone, e.g. once the original image's aspect is known. */
  retarget(to: FlipRect): void;
  /** Crossfade the clone to the full-resolution source once it is available. */
  upgradeImage(src: string): void;
}

function styleFlipImage(img: HTMLImageElement) {
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  Object.assign(img.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    objectPosition: "center",
    userSelect: "none",
    pointerEvents: "none",
  });
}

function playFlip({
  from,
  to,
  src,
  fit,
  duration,
  fadeOut,
  coverTargets,
  onCleanup,
}: {
  from: FlipRect;
  to: FlipRect;
  src: string;
  fit: "cover" | "contain";
  duration: number;
  fadeOut: number;
  /** Image layers that stay hidden until the clone lands. */
  coverTargets?: CoverTargets;
  onCleanup?: () => void;
}): FlipController | null {
  if (!canAnimate() || !src || !isUsableRect(from) || !isUsableRect(to)) return null;
  cancelActiveFlip();
  const revealTarget = coverTargets ? hideCoverTargets(coverTargets) : null;

  const layer = document.createElement("div");
  layer.setAttribute("data-preview-flip", "");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, {
    position: "fixed",
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    zIndex: "80",
    pointerEvents: "none",
    overflow: "hidden",
    borderRadius: "var(--radius-lg, var(--radius, 0.625rem))",
    background: "color-mix(in oklab, var(--muted, #f5f5f5) 40%, transparent)",
    willChange: "left, top, width, height, opacity",
    opacity: "1",
  });

  const img = document.createElement("img");
  img.src = src;
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  Object.assign(img.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    objectFit: fit,
    objectPosition: "center",
    userSelect: "none",
    pointerEvents: "none",
  });
  let currentImg = img;
  layer.appendChild(img);
  document.body.appendChild(layer);

  const transitionsFor = (ms: number) => {
    const list = [
      `left ${ms}ms ${EASE}`,
      `top ${ms}ms ${EASE}`,
      `width ${ms}ms ${EASE}`,
      `height ${ms}ms ${EASE}`,
    ];
    if (fadeOut > 0) {
      const fade = Math.min(fadeOut, ms);
      list.push(`opacity ${fade}ms ease-out ${Math.max(0, ms - fade)}ms`);
    }
    return list.join(", ");
  };
  const moveTo = (rect: FlipRect) => {
    layer.style.left = `${rect.left}px`;
    layer.style.top = `${rect.top}px`;
    layer.style.width = `${rect.width}px`;
    layer.style.height = `${rect.height}px`;
  };

  // Commit the starting geometry before enabling transitions.
  void layer.offsetWidth;
  layer.style.transition = transitionsFor(duration);
  moveTo(to);
  if (fadeOut > 0) layer.style.opacity = "0";

  const startedAt = performance.now();
  let target = to;
  let timer = 0;
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    layer.removeEventListener("transitionend", onEnd);
    revealTarget?.();
    layer.remove();
    onCleanup?.();
    if (activeCleanup === cleanup) activeCleanup = null;
  };
  const onEnd = (e: TransitionEvent) => {
    if (e.target === layer && e.propertyName === "left") cleanup();
  };
  layer.addEventListener("transitionend", onEnd);
  timer = window.setTimeout(cleanup, duration + 100);
  activeCleanup = cleanup;

  return {
    retarget(next) {
      if (finished || !isUsableRect(next)) return;
      const moved =
        Math.abs(next.left - target.left) >= 0.5 ||
        Math.abs(next.top - target.top) >= 0.5 ||
        Math.abs(next.width - target.width) >= 0.5 ||
        Math.abs(next.height - target.height) >= 0.5;
      if (!moved) return;
      target = next;
      const remaining = Math.max(160, duration - (performance.now() - startedAt));
      const current = toRect(layer.getBoundingClientRect());
      layer.style.transition = "none";
      moveTo(current);
      void layer.offsetWidth;
      layer.style.transition = transitionsFor(remaining);
      moveTo(next);
      window.clearTimeout(timer);
      timer = window.setTimeout(cleanup, remaining + 100);
    },
    upgradeImage(nextSrc) {
      if (finished || !nextSrc || nextSrc === currentImg.currentSrc || nextSrc === currentImg.src) return;
      const next = document.createElement("img");
      styleFlipImage(next);
      next.style.opacity = "0";
      next.style.transition = "opacity 100ms ease-out";
      const reveal = () => {
        if (finished) return;
        next.style.opacity = "1";
        const previous = currentImg;
        currentImg = next;
        window.setTimeout(() => {
          if (next.isConnected) previous.remove();
        }, 120);
      };
      next.addEventListener(
        "load",
        () => {
          const decoded = next.decode?.();
          if (decoded) void decoded.then(reveal, reveal);
          else reveal();
        },
        { once: true },
      );
      next.src = nextSrc;
      layer.appendChild(next);
    },
  };
}

/** Grid thumbnail → the actual contained image area inside the preview stage. */
export function playPreviewOpenFlip(origin: PreviewOrigin | null | undefined, stage: Element | null | undefined): boolean {
  if (!origin || !stage || !(stage instanceof HTMLElement) || !canAnimate()) return false;
  const main = stage.querySelector<HTMLImageElement>(IMAGE_SELECTOR);
  const thumb = stage.querySelector<HTMLImageElement>(THUMB_SELECTOR);
  // Prefer the real image's aspect; provider thumbnails may be cropped to a square.
  const aspect = imageAspect(main) ?? imageAspect(thumb) ?? origin.aspect;
  if (!aspect) return false;
  const targetFor = (a: number) => containRect(innerRectOf(stage, finalRectOf(stage)), a);
  const to = targetFor(aspect);
  if (!intersectsViewport(origin.rect) || !intersectsViewport(to)) return false;

  let flip: FlipController | null = null;
  let frame = 0;
  let currentAspect = aspect;
  const stopPolling = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const applyMainAspect = () => {
    const nextAspect = imageAspect(main);
    if (!flip || !nextAspect) return false;
    if (Math.abs(nextAspect - currentAspect) > 0.001) {
      currentAspect = nextAspect;
      const next = targetFor(nextAspect);
      if (intersectsViewport(next)) flip.retarget(next);
    }
    return true;
  };
  const onMainLoad = () => {
    applyMainAspect();
    stopPolling();
    if (flip && main) flip.upgradeImage(main.currentSrc || main.src || "");
    main?.removeEventListener("load", onMainLoad);
  };
  const pollMain = () => {
    frame = 0;
    if (!flip) return;
    // Dimensions often become available before the full image load event fires.
    if (applyMainAspect()) stopPolling();
    else frame = requestAnimationFrame(pollMain);
  };
  const stopWatchers = () => {
    stopPolling();
    main?.removeEventListener("load", onMainLoad);
  };

  flip = playFlip({
    from: origin.rect,
    to,
    src: origin.src,
    fit: "cover",
    duration: ENTER_MS,
    fadeOut: 0,
    coverTargets: {
      find: () => Array.from(stage.querySelectorAll<HTMLElement>(`${IMAGE_SELECTOR}, ${THUMB_SELECTOR}`)),
    },
    onCleanup: stopWatchers,
  });
  if (!flip) return false;
  if (main) {
    const hasAspect = !!imageAspect(main);
    if (main.complete && hasAspect) {
      flip.upgradeImage(main.currentSrc || main.src || "");
    } else {
      main.addEventListener("load", onMainLoad);
      if (!hasAspect) frame = requestAnimationFrame(pollMain);
    }
  }
  return true;
}

function stageImageForClose(
  stage: HTMLElement,
  fallbackSrc: string,
  fallbackAspect: number | null,
): { src: string; aspect: number | null } {
  const loaded = stage.dataset.previewImageLoaded === "1";
  const main = stage.querySelector<HTMLImageElement>(IMAGE_SELECTOR);
  if (loaded && main) {
    return {
      src: main.currentSrc || main.src || fallbackSrc,
      aspect: imageAspect(main) ?? fallbackAspect,
    };
  }
  const thumb = stage.querySelector<HTMLImageElement>(THUMB_SELECTOR);
  return {
    src: thumb?.currentSrc || thumb?.src || fallbackSrc,
    aspect: imageAspect(thumb) ?? fallbackAspect,
  };
}

/** Contained preview image → grid thumbnail, for closing the preview. */
export function playPreviewReturnFlip(origin: PreviewOrigin | null | undefined): boolean {
  if (!origin || !canAnimate()) return false;
  const stage = document.querySelector<HTMLElement>(STAGE_SELECTOR);
  if (!stage) return false;
  const { src, aspect } = stageImageForClose(stage, origin.src, origin.aspect);
  if (!aspect) return false;
  const from = containRect(innerRectOf(stage, rectOf(stage)), aspect);
  const targetEl = origin.element?.isConnected ? origin.element : null;
  const to = targetEl ? rectOf(targetEl) : origin.rect;
  if (!intersectsViewport(from) || !intersectsViewport(to)) return false;
  playFlip({
    from,
    to,
    src,
    fit: "cover",
    duration: LEAVE_MS,
    fadeOut: 0,
    coverTargets: targetEl
      ? { find: () => (targetEl.isConnected ? [targetEl] : []) }
      : { find: () => { const el = gridThumbFor(origin.itemPath); return el ? [el] : []; }, watch: true },
  });
  return true;
}

/** Preload an image after hover intent; the returned function cancels the pending timer. */
export function preloadImage(url: string, delay = 100): () => void {
  if (typeof window === "undefined" || !url) return () => {};
  if (preloadedImages.has(url) || pendingPreloads.has(url)) return () => {};
  const timer = window.setTimeout(() => {
    pendingPreloads.delete(url);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      preloadedImages.add(url);
      void img.decode?.().catch(() => {});
    };
    img.onerror = () => {
      preloadedImages.delete(url);
    };
    img.src = url;
  }, delay);
  pendingPreloads.set(url, timer);
  return () => {
    if (pendingPreloads.get(url) !== timer) return;
    window.clearTimeout(timer);
    pendingPreloads.delete(url);
  };
}
