import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";

/**
 * Córtex: edge auto-scroll for timeline drags. While a selection box, a clip move, a trim or a
 * playhead scrub is held near (or past) the edge of the visible timeline, the timeline keeps
 * scrolling, like CapCut and Premiere. After each scroll step the last pointer position is replayed
 * as a synthetic move, so the gesture that owns the pointer recomputes against the new view.
 */

const EDGE_ZONE = 48;
const PHONE_EDGE_ZONE = 36;
const MIN_SPEED = 3;
const MAX_SPEED = 26;
const DRAG_THRESHOLD = 6;

export const TIMELINE_SCROLL_SELECTOR = '[data-testid="timeline-tracks-scroll"]';

/**
 * Scroll step for one frame along one axis. Speed ramps up inside the edge zone and is at full
 * speed once the pointer is past the edge. Returns 0 when the pointer is clear of both edges or
 * the view is already at that end.
 */
export function getEdgeAutoScrollDelta(
  pointer: number,
  start: number,
  end: number,
  scroll: number,
  maxScroll: number,
  edgeZone = EDGE_ZONE,
): number {
  if (end - start <= edgeZone * 2 || maxScroll <= 0) return 0;
  const speed = (depth: number) => {
    const progress = Math.max(0, Math.min(1, depth / edgeZone));
    return MIN_SPEED + (MAX_SPEED - MIN_SPEED) * progress * progress;
  };
  if (pointer < start + edgeZone && scroll > 0) {
    return -Math.min(scroll, speed(start + edgeZone - pointer));
  }
  if (pointer > end - edgeZone && scroll < maxScroll) {
    return Math.min(maxScroll - scroll, speed(pointer - (end - edgeZone)));
  }
  return 0;
}

/** Horizontal scroll of the timeline that contains `element`, for scroll-proof drag deltas. */
export function timelineScrollLeft(element: Element | null | undefined): number {
  return element?.closest<HTMLElement>(TIMELINE_SCROLL_SELECTOR)?.scrollLeft ?? 0;
}

type Mode = { vertical: boolean };

interface Gesture {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  /** null until a drag that may auto-scroll owns this pointer. */
  mode: Mode | null;
  ruler: boolean;
  modifiers: { altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean };
}

// Drags whose math follows the view once it scrolls. Anything else (markers, gain and automation
// points, transitions, fades) keeps the old behaviour.
const CLIP_BODY = "[data-timeline-clip], [data-timeline-move]";
const EXCLUDED = "[data-marker-id], [data-clip-gain-line], [data-gain-hit], [data-gain-point], [data-clip-fade], [data-timeline-transition], [data-automation-lane], [data-automation-point], [data-automation-hit], input, textarea, select";

function modeFor(target: Element, tracks: HTMLElement, event: PointerEvent): { mode: Mode | null; ruler: boolean } {
  if (target.closest(EXCLUDED)) return { mode: null, ruler: false };
  if (target.closest("[data-timeline-ruler]")) return { mode: { vertical: false }, ruler: true };
  if (!tracks.contains(target)) return { mode: null, ruler: false };
  const trim = target.closest("[data-timeline-trim]");
  // Alt on a trim handle is the split (J/L cut) edit, which measures from its own start point.
  if (trim) return { mode: event.altKey ? null : { vertical: false }, ruler: false };
  if (target.closest(CLIP_BODY)) return { mode: { vertical: true }, ruler: false };
  // Empty area: armed later by the selection box, which only starts on a real box gesture.
  return { mode: null, ruler: false };
}

export interface TimelineEdgeAutoScroll {
  /** Lets the gesture that owns the current pointer auto-scroll (used by the selection box). */
  enable: (mode: Mode) => void;
  /** True while a ruler scrub is held, so the seek can stay inside the visible area. */
  isRulerDragActive: () => boolean;
}

export function useTimelineEdgeAutoScroll(
  containerRef: RefObject<HTMLElement | null>,
  tracksRef: RefObject<HTMLElement | null>,
  options: { phone: boolean; tool: string },
): TimelineEdgeAutoScroll {
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef<number | null>(null);
  const scrolledLastFrame = useRef(false);
  const settings = useRef(options);
  settings.current = options;

  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    scrolledLastFrame.current = false;
    gesture.current = null;
  }, []);

  const replay = useCallback((g: Gesture) => {
    const init = { bubbles: true, cancelable: true, clientX: g.x, clientY: g.y, buttons: 1, ...g.modifiers };
    // Mouse gestures listen to mousemove (and ignore pointer events with an id); touch and pen
    // gestures match their pointerId.
    const event = g.pointerType === "mouse" || typeof PointerEvent === "undefined"
      ? new MouseEvent("mousemove", init)
      : new PointerEvent("pointermove", { ...init, pointerId: g.pointerId, pointerType: g.pointerType, isPrimary: true });
    document.dispatchEvent(event);
  }, []);

  const tick = useCallback(() => {
    frame.current = null;
    const g = gesture.current;
    const tracks = tracksRef.current;
    if (!g || !tracks) return;
    // The previous step's scroll has been laid out by now: let the owner recompute.
    if (scrolledLastFrame.current) replay(g);
    scrolledLastFrame.current = false;
    if (g.mode && g.moved) {
      const rect = tracks.getBoundingClientRect();
      const zone = settings.current.phone ? PHONE_EDGE_ZONE : EDGE_ZONE;
      const right = rect.left + tracks.clientWidth;
      const dx = getEdgeAutoScrollDelta(g.x, rect.left, right, tracks.scrollLeft, tracks.scrollWidth - tracks.clientWidth, zone);
      const dy = g.mode.vertical
        ? getEdgeAutoScrollDelta(g.y, rect.top, rect.top + tracks.clientHeight, tracks.scrollTop, tracks.scrollHeight - tracks.clientHeight, zone)
        : 0;
      if (dx || dy) {
        tracks.scrollLeft += dx;
        tracks.scrollTop += dy;
        scrolledLastFrame.current = true;
      }
    }
    frame.current = requestAnimationFrame(tick);
  }, [tracksRef, replay]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onDown = (event: PointerEvent) => {
      const tracks = tracksRef.current;
      if (gesture.current) {
        // A second finger (pinch) ends any auto-scroll.
        if (event.pointerId !== gesture.current.pointerId) stop();
        return;
      }
      if (!tracks || !(event.target instanceof Element)) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (settings.current.tool !== "select") return;
      const { mode, ruler } = modeFor(event.target, tracks, event);
      gesture.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType || "mouse",
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        mode,
        ruler,
        modifiers: { altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey },
      };
      frame.current = requestAnimationFrame(tick);
    };
    const onMove = (event: PointerEvent) => {
      const g = gesture.current;
      if (!g || event.pointerId !== g.pointerId || !event.isTrusted) return;
      g.x = event.clientX;
      g.y = event.clientY;
      g.modifiers = { altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
      if (!g.moved && Math.hypot(g.x - g.startX, g.y - g.startY) > DRAG_THRESHOLD) g.moved = true;
      // A mouse released outside the window never sends pointerup here.
      if (g.pointerType === "mouse" && (event.buttons & 1) === 0) stop();
    };
    // A native pan (phone swipe) cancels the pointer, so a plain scroll never auto-scrolls.
    const onEnd = (event: PointerEvent) => {
      if (gesture.current && event.pointerId === gesture.current.pointerId) stop();
    };
    container.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onEnd, true);
    window.addEventListener("pointercancel", onEnd, true);
    window.addEventListener("blur", stop);
    return () => {
      container.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onEnd, true);
      window.removeEventListener("pointercancel", onEnd, true);
      window.removeEventListener("blur", stop);
      stop();
    };
  }, [containerRef, tracksRef, tick, stop]);

  return useMemo(() => ({
    enable: (mode: Mode) => {
      if (gesture.current) gesture.current.mode = mode;
    },
    isRulerDragActive: () => Boolean(gesture.current?.ruler && gesture.current.moved),
  }), []);
}
