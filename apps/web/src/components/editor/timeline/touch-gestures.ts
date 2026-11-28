import { useEffect, useMemo, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

const LONG_PRESS_MS = 380;
const LONG_PRESS_SLOP = 8;

export function useTimelineTouchGesture() {
  const pointerId = useRef<number | null>(null);
  const suppressMouseUntil = useRef(0);
  const touchTap = useRef(false);
  const captureTarget = useRef<Element | null>(null);
  useEffect(() => () => {
    if (pointerId.current !== null) {
      try { captureTarget.current?.releasePointerCapture?.(pointerId.current); } catch { /* Browser may already release capture. */ }
      pointerId.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }
  }, []);
  /**
   * CapCut-style press-and-hold: a finger that stays still for LONG_PRESS_MS lifts the clip and
   * the same finger drags it. Moving first is a timeline scroll, so the timer is cancelled and
   * the browser keeps the pan. Once lifted, touchmove is cancelled so the page cannot scroll.
   */
  const armLongPress = (event: ReactPointerEvent, onLongPress: (event: ReactMouseEvent) => void | boolean) => {
    const id = event.pointerId;
    const target = event.currentTarget;
    const startX = event.clientX;
    const startY = event.clientY;
    const lift = event as unknown as ReactMouseEvent;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const blockScroll = (touch: TouchEvent) => { if (touch.cancelable) touch.preventDefault(); };
    const cleanup = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    const release = () => {
      document.removeEventListener("touchmove", blockScroll);
      document.removeEventListener("touchend", release);
      document.removeEventListener("touchcancel", release);
    };
    function onMove(move: PointerEvent) {
      if (move.pointerId === id && Math.hypot(move.clientX - startX, move.clientY - startY) > LONG_PRESS_SLOP) cleanup();
    }
    function onUp(up: PointerEvent) { if (up.pointerId === id) cleanup(); }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    timer = setTimeout(() => {
      cleanup();
      touchTap.current = false;
      pointerId.current = id;
      captureTarget.current = target;
      document.addEventListener("touchmove", blockScroll, { passive: false });
      document.addEventListener("touchend", release);
      document.addEventListener("touchcancel", release);
      try { target.setPointerCapture?.(id); } catch { /* Window listeners still complete the gesture. */ }
      try { navigator.vibrate?.(12); } catch { /* Haptics are optional. */ }
      if (onLongPress(lift) === false) {
        pointerId.current = null;
        release();
      }
    }, LONG_PRESS_MS);
  };
  return useMemo(() => ({
    pointerId,
    shouldIgnoreMouse(event: ReactMouseEvent) {
      return !("pointerType" in event) && performance.now() < suppressMouseUntil.current;
    },
    bodyPointerDown(event: ReactPointerEvent, onLongPress?: (event: ReactMouseEvent) => void | boolean) {
      if (!event.pointerType || event.pointerType === "mouse") return;
      suppressMouseUntil.current = performance.now() + 1000;
      touchTap.current = true;
      // Body taps select through click; native swipes remain timeline scrolling.
      event.stopPropagation();
      if (onLongPress) armLongPress(event, onLongPress);
    },
    start(event: ReactPointerEvent, callback: (event: ReactMouseEvent) => void | boolean) {
      if (!event.pointerType || event.pointerType === "mouse") return;
      suppressMouseUntil.current = performance.now() + 1000;
      touchTap.current = false;
      pointerId.current = event.pointerId;
      captureTarget.current = event.currentTarget;
      event.preventDefault();
      event.stopPropagation();
      try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* Window listeners still complete the gesture. */ }
      if (callback(event) === false) {
        pointerId.current = null;
        try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* Already released. */ }
      }
    },
    consumeTap() {
      const tapped = touchTap.current;
      touchTap.current = false;
      return tapped;
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps -- armLongPress only touches refs
  }), []);
}

/** Share mouse and touch gesture lifecycles while ignoring unrelated fingers. */
export function listenTimelineGesture(
  pointerId: { current: number | null },
  move: (event: MouseEvent) => void,
  end: (event: MouseEvent) => void | Promise<void>,
  cancel: (event: MouseEvent) => void | Promise<void> = end,
): () => void {
  let ended = false;
  const matches = (event: MouseEvent) => "pointerId" in event
    ? pointerId.current === (event as PointerEvent).pointerId
    : pointerId.current === null;
  const onMove = (event: MouseEvent) => { if (!ended && matches(event)) move(event); };
  const onEnd = (event: MouseEvent) => {
    if (ended || !matches(event)) return;
    ended = true;
    void Promise.resolve((event.type === "pointercancel" ? cancel : end)(event)).finally(() => { pointerId.current = null; });
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onEnd);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onEnd);
  window.addEventListener("pointercancel", onEnd);
  return () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onEnd);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
  };
}
