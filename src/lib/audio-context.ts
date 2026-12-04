// [役割] アプリ全体で1つの AudioContext を共有する
type AudioContextRef = { current: AudioContext | null };

/**
 * Returns the app-wide AudioContext stored in `ref`, creating it on first use.
 * Returns null when the browser has no Web Audio support.
 */
export function getSharedAudioContext(ref: AudioContextRef): AudioContext | null {
  if (ref.current) return ref.current;
  const AudioContextClass =
    window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  ref.current = new AudioContextClass();
  return ref.current;
}
