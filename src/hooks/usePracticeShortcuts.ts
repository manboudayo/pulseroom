// [役割] 練習プレイヤーのキーボードショートカット（Space・←→・L・C・S・Esc）
import { useEffect, useRef } from "react";

export interface PracticeShortcutHandlers {
  togglePlayback: () => void;
  seekBy: (deltaSec: number) => void;
  toggleOrientation: () => void;
  toggleClick: () => void;
  toggleSettings: () => void;
  closeSettings: () => void;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable));
}

/**
 * Keyboard shortcuts for the practice view (PC / external keyboard on iPad).
 * Space: play/pause, ←/→: ∓5s, L: orientation, C: click, S: settings, Esc: close settings.
 * Handlers are read through a ref so the listener always sees the latest state.
 */
export function usePracticeShortcuts(enabled: boolean, handlers: PracticeShortcutHandlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      const h = handlersRef.current;
      const key = event.key.toLowerCase();
      if (event.code === "Space") {
        event.preventDefault();
        h.togglePlayback();
      } else if (event.code === "ArrowLeft") {
        event.preventDefault();
        h.seekBy(-5);
      } else if (event.code === "ArrowRight") {
        event.preventDefault();
        h.seekBy(5);
      } else if (key === "l") {
        event.preventDefault();
        h.toggleOrientation();
      } else if (key === "c") {
        event.preventDefault();
        h.toggleClick();
      } else if (key === "s") {
        event.preventDefault();
        h.toggleSettings();
      } else if (event.code === "Escape") {
        h.closeSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
