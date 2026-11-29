import { useRef, type TouchEvent } from 'react';

export function useBoardSwipe(
  onSwipeLeft: () => void,
  onSwipeRight: () => void,
  options?: { ignoreInteractiveBoard?: boolean },
) {
  const startRef = useRef<{ x: number; y: number } | null>(null);

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) {
      startRef.current = null;
      return;
    }
    if (options?.ignoreInteractiveBoard) {
      const target = e.target as Element | null;
      if (target?.closest('cg-board, piece')) {
        startRef.current = null;
        return;
      }
    }
    const t = e.touches[0]!;
    startRef.current = { x: t.clientX, y: t.clientY };
  };

  const onTouchEnd = (e: TouchEvent) => {
    if (!startRef.current || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0]!;
    const dx = t.clientX - startRef.current.x;
    const dy = t.clientY - startRef.current.y;
    startRef.current = null;

    if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0) onSwipeLeft();
      else onSwipeRight();
    }
  };

  const onTouchCancel = () => {
    startRef.current = null;
  };

  return { onTouchStart, onTouchEnd, onTouchCancel };
}
