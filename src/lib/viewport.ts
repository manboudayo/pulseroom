// [役割] 縦表示・横表示の判定と切り替え
import { useEffect, useState } from "react";

export type DeviceProfile = "phone" | "tablet" | "desktop";
export type OrientationMode = "auto" | "portrait" | "landscape";
export type ResolvedOrientation = "portrait" | "landscape";

const ORIENTATION_MODE_KEY = "pulseroom:orientation-mode:v1";

function readMetrics() {
  const width = typeof window !== "undefined" ? window.innerWidth : 1280;
  const height = typeof window !== "undefined" ? window.innerHeight : 800;
  const deviceProfile: DeviceProfile = width <= 760 ? "phone" : width <= 1180 ? "tablet" : "desktop";
  const detectedOrientation: ResolvedOrientation = width > height ? "landscape" : "portrait";
  const isCompactLandscape = detectedOrientation === "landscape" && height <= 500;
  return { width, height, deviceProfile, detectedOrientation, isCompactLandscape };
}

function loadOrientationMode(): OrientationMode {
  try {
    const saved = localStorage.getItem(ORIENTATION_MODE_KEY);
    if (saved === "auto" || saved === "portrait" || saved === "landscape") return saved;
  } catch {
    // ignore storage errors
  }
  return "auto";
}

export function useViewportLayout() {
  const [metrics, setMetrics] = useState(readMetrics);
  const [orientationMode, setOrientationModeState] = useState<OrientationMode>(loadOrientationMode);

  useEffect(() => {
    const update = () => setMetrics(readMetrics());
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    const mq = window.matchMedia?.("(orientation: landscape)");
    mq?.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      mq?.removeEventListener?.("change", update);
    };
  }, []);

  const setOrientationMode = (mode: OrientationMode) => {
    setOrientationModeState(mode);
    try {
      localStorage.setItem(ORIENTATION_MODE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  };

  const effectiveOrientation: ResolvedOrientation =
    orientationMode === "auto" ? metrics.detectedOrientation : orientationMode;

  const deviceLabel =
    metrics.deviceProfile === "phone"
      ? "スマホ表示"
      : metrics.deviceProfile === "tablet"
        ? "iPad表示"
        : "PC表示";

  return {
    ...metrics,
    deviceLabel,
    orientationMode,
    setOrientationMode,
    effectiveOrientation,
  };
}
