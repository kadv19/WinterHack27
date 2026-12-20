import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import "./tour.css";

export interface TourStep {
  id: string;
  /** data-tour ids to highlight. Several ids are highlighted together as one block. Omit for a centered card. */
  targets?: string[];
  title: string;
  body: string;
  /** Extra line shown when the target is not on screen right now (for example, no offer yet). */
  whenMissing?: string;
  /** Route to show this step on. The tour navigates there if needed. */
  path?: string;
  placement?: "auto" | "top" | "bottom";
}

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface Size {
  w: number;
  h: number;
}

export type TourCloseReason = "finish" | "skip";

export interface GuidedTourProps {
  steps: TourStep[];
  open: boolean;
  onClose: (reason: TourCloseReason) => void;
  /** Current route, so steps with a `path` can navigate. */
  currentPath?: string;
  onNavigate?: (path: string) => void;
  /** How long to wait for a target to appear before showing the step without a spotlight. */
  targetWaitMs?: number;
  /** Same, for steps that first navigate to another route. */
  navigateWaitMs?: number;
}

const SPOT_PADDING = 8;

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function unionRect(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let top = Infinity;
  let left = Infinity;
  let bottom = -Infinity;
  let right = -Infinity;
  for (const r of rects) {
    top = Math.min(top, r.top);
    left = Math.min(left, r.left);
    bottom = Math.max(bottom, r.top + r.height);
    right = Math.max(right, r.left + r.width);
  }
  return { top, left, width: right - left, height: bottom - top };
}

export function inflate(r: Rect, by: number): Rect {
  return { top: r.top - by, left: r.left - by, width: r.width + by * 2, height: r.height + by * 2 };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export interface CardPlacement {
  mode: "float" | "dock-top" | "dock-bottom" | "center";
  top: number;
  left: number;
  width: number;
}

/**
 * Where the explanation card goes. Below the target if it fits, else above, else docked to the
 * screen edge farthest from the target (this is the normal case on phones and for tall targets).
 */
export function placeCard(
  target: Rect | null,
  card: Size,
  viewport: Size,
  opts: { gap?: number; margin?: number; prefer?: "auto" | "top" | "bottom" } = {},
): CardPlacement {
  const gap = opts.gap ?? 14;
  const margin = opts.margin ?? 12;
  const width = Math.min(card.w, viewport.w - margin * 2);
  const centerLeft = Math.max(margin, (viewport.w - width) / 2);

  if (!target) {
    return { mode: "center", top: Math.max(margin, (viewport.h - card.h) / 2), left: centerLeft, width };
  }

  const spaceBelow = viewport.h - (target.top + target.height) - gap - margin;
  const spaceAbove = target.top - gap - margin;
  const left = clamp(target.left + target.width / 2 - width / 2, margin, Math.max(margin, viewport.w - width - margin));
  const order: Array<"top" | "bottom"> = opts.prefer === "top" ? ["top", "bottom"] : ["bottom", "top"];

  for (const side of order) {
    if (side === "bottom" && spaceBelow >= card.h) {
      return { mode: "float", top: target.top + target.height + gap, left, width };
    }
    if (side === "top" && spaceAbove >= card.h) {
      return { mode: "float", top: target.top - gap - card.h, left, width };
    }
  }

  const centerY = target.top + target.height / 2;
  return { mode: centerY < viewport.h / 2 ? "dock-bottom" : "dock-top", top: 0, left: centerLeft, width };
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

function findTargets(step: TourStep | undefined): HTMLElement[] {
  if (!step?.targets) return [];
  const found: HTMLElement[] = [];
  for (const id of step.targets) {
    const el = document.querySelector<HTMLElement>(`[data-tour="${id}"]`);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) found.push(el);
  }
  return found;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollTargetIntoView(el: HTMLElement): void {
  const r = el.getBoundingClientRect();
  const vh = window.innerHeight;
  const comfortable = r.top >= 72 && r.bottom <= vh - 72;
  if (comfortable || typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    block: r.height > vh * 0.6 ? "start" : "center",
    inline: "nearest",
  });
}

/**
 * Spotlight tour with no dependencies. It dims the page, rings the target element
 * ([data-tour="..."]), and shows a card with Back / Next / Skip. Steps whose target is not on
 * screen are shown as a centered card, so features that only exist in some states still get explained.
 */
export function GuidedTour({
  steps,
  open,
  onClose,
  currentPath,
  onNavigate,
  targetWaitMs = 500,
  navigateWaitMs = 1500,
}: GuidedTourProps) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [missing, setMissing] = useState(false);
  const [glide, setGlide] = useState(false);
  const [viewport, setViewport] = useState<Size>(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [cardSize, setCardSize] = useState<Size>({ w: 360, h: 230 });

  const cardRef = useRef<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const stepStartRef = useRef(0);
  const scrolledRef = useRef(false);
  const pathRef = useRef(currentPath);
  pathRef.current = currentPath;
  const prevPathRef = useRef<string | undefined>(undefined);
  const titleId = useId();
  const bodyId = useId();

  const step = steps[index];
  const isLast = index === steps.length - 1;

  const close = useCallback((reason: TourCloseReason) => onClose(reason), [onClose]);

  // Opening: start at step 1, make the page behind the tour unreachable, remember focus.
  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setRect(null);
    prevPathRef.current = undefined;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    return () => {
      root?.removeAttribute("inert");
      returnFocusRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  // Entering a step: reset timers, navigate if the step lives on another route.
  useEffect(() => {
    if (!open || !step) return;
    stepStartRef.current = performance.now();
    scrolledRef.current = false;
    setMissing(false);
    setGlide(true);
    const glideTimer = window.setTimeout(() => setGlide(false), 420);

    const stepPath = step.path;
    if (stepPath && pathRef.current !== undefined && stepPath !== pathRef.current) onNavigate?.(stepPath);
    if (prevPathRef.current !== undefined && stepPath !== prevPathRef.current) setRect(null);
    prevPathRef.current = stepPath;

    return () => window.clearTimeout(glideTimer);
    // onNavigate identity is irrelevant; the step index drives this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, index]);

  // Follow the target every frame. Handles scrolling, layout shifts, maps loading, route changes.
  useEffect(() => {
    if (!open || !step) return;
    let raf = 0;
    const tick = () => {
      const els = findTargets(step);
      if (els.length > 0) {
        const next = unionRect(els.map(rectOf));
        setRect((prev) => (sameRect(prev, next) ? prev : next));
        setMissing(false);
        if (!scrolledRef.current) {
          scrolledRef.current = true;
          scrollTargetIntoView(els[0]!);
        }
      } else if (step.targets && step.targets.length > 0) {
        const navigating = !!step.path && step.path !== pathRef.current;
        const wait = navigating ? navigateWaitMs : targetWaitMs;
        if (performance.now() - stepStartRef.current > wait) {
          setRect(null);
          setMissing(true);
        }
      } else {
        setRect(null);
        setMissing(false);
      }
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewport((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, step, targetWaitMs, navigateWaitMs]);

  // Measure the card so it can be placed without covering the target.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!open || !el) return;
    const measure = () => {
      const w = el.offsetWidth || 360;
      const h = el.offsetHeight || 230;
      setCardSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, index, missing]);

  // Keep keyboard focus on the primary button of the current step.
  useEffect(() => {
    if (open) nextRef.current?.focus({ preventScroll: true });
  }, [open, index]);

  const goBack = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);
  const goNext = useCallback(() => {
    if (index >= steps.length - 1) close("finish");
    else setIndex((i) => i + 1);
  }, [index, steps.length, close]);

  // Keyboard: Esc closes, arrows move, Tab stays inside the card.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close("skip");
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
      } else if (e.key === "Tab") {
        const buttons = Array.from(cardRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (buttons.length === 0) return;
        const first = buttons[0]!;
        const last = buttons[buttons.length - 1]!;
        const active = document.activeElement;
        if (!cardRef.current?.contains(active)) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close, goNext, goBack]);

  if (!open || !step) return null;

  const spot = rect ? inflate(rect, SPOT_PADDING) : null;
  const placement = placeCard(spot, cardSize, viewport, { prefer: step.placement === "top" ? "top" : "bottom" });
  const cardStyle: CSSProperties = {
    width: placement.width,
    left: placement.left,
    top: placement.mode === "float" || placement.mode === "center" ? placement.top : undefined,
  };
  const progress = `Step ${index + 1} of ${steps.length}`;

  return createPortal(
    <div className="br-tour-root" data-testid="guided-tour">
      <div className="br-tour-catcher" aria-hidden="true" />
      {spot ? (
        <div
          className={`br-tour-spot ${glide ? "br-tour-spot--glide" : ""}`}
          style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }}
          aria-hidden="true"
          data-testid="tour-spotlight"
        />
      ) : (
        <div className="br-tour-dim" aria-hidden="true" />
      )}

      <div
        key={step.id}
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className={`br-tour-card br-tour-card--${placement.mode}`}
        style={cardStyle}
      >
        <div className="br-tour-eyebrow">{progress}</div>
        <h2 id={titleId} className="br-tour-title">
          {step.title}
        </h2>
        <p id={bodyId} className="br-tour-body">
          {step.body}
        </p>
        {missing && step.whenMissing && <p className="br-tour-note">{step.whenMissing}</p>}

        <div className="br-tour-dots" aria-hidden="true">
          {steps.map((s, i) => (
            <span key={s.id} className={`br-tour-dot ${i === index ? "is-active" : i < index ? "is-done" : ""}`} />
          ))}
        </div>

        <div className="br-tour-actions">
          <button type="button" className="br-tour-btn br-tour-btn--link" onClick={() => close("skip")}>
            Skip tour
          </button>
          <div className="br-tour-actions__main">
            <button type="button" className="br-tour-btn" onClick={goBack} disabled={index === 0}>
              Back
            </button>
            <button ref={nextRef} type="button" className="br-tour-btn br-tour-btn--primary" onClick={goNext}>
              {isLast ? "Finish" : "Next"}
            </button>
          </div>
        </div>
      </div>

      <div className="br-tour-sr" aria-live="polite">
        {`${progress}: ${step.title}`}
      </div>
    </div>,
    document.body,
  );
}
