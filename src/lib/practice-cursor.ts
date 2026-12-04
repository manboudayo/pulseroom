// [役割] 今の時刻で鳴っている歌詞・コードと、次の歌詞・コードを求める
// Which lyric line / chord is playing at a given time, and which one comes next.

type Timed = { startSec: number | null; endSec: number | null };

const isActiveAt = (item: Timed, timeSec: number) =>
  item.startSec !== null && timeSec >= item.startSec && (item.endSec === null || timeSec < item.endSec);

/**
 * `items` must be in playback order. The active item is the first one covering `timeSec`;
 * "next" is the item after it, or (between items) the first one that starts later.
 */
export function cursorAt<T extends Timed>(items: readonly T[], timeSec: number): { active: T | undefined; next: T | undefined } {
  const activeIndex = items.findIndex((item) => isActiveAt(item, timeSec));
  if (activeIndex >= 0) return { active: items[activeIndex], next: items[activeIndex + 1] };
  return { active: undefined, next: items.find((item) => item.startSec !== null && item.startSec > timeSec) };
}

/** Sort timed items by start; items without a start go last. */
export function byStart<T extends Timed>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.startSec ?? Number.POSITIVE_INFINITY) - (b.startSec ?? Number.POSITIVE_INFINITY));
}
