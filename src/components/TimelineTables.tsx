// [役割] 画面: 拍子タイムテーブルとテンポタイムテーブル（ms の小数点以下まで）
export interface MeterSegment {
  startSec: number;
  endSec: number;
  numerator: number;
  denominator: number;
  bars: number;
  startBar: number;
}

export interface TempoSegment {
  startSec: number;
  endSec: number;
  bpm: number;
  bpmEnd: number | null;
}

export interface TimelineTablesProps {
  meterSegments: MeterSegment[];
  tempoSegments: TempoSegment[];
  currentTime: number;
  onSeekTo: (sec: number) => void;
}

export function formatPreciseTime(sec: number): string {
  const safeSec = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMicros = Math.round(safeSec * 1_000_000);
  const minutes = Math.floor(totalMicros / 60_000_000);
  const remainderMicros = totalMicros % 60_000_000;
  const seconds = Math.floor(remainderMicros / 1_000_000);
  const micros = remainderMicros % 1_000_000;

  const ss = String(seconds).padStart(2, '0');
  const ssssss = String(micros).padStart(6, '0');
  return `${minutes}:${ss}.${ssssss}`;
}

function formatDuration(startSec: number, endSec: number): string {
  const duration = Math.max(0, endSec - startSec);
  return `${duration.toFixed(6)} 秒`;
}

function formatBarRange(startBar: number, bars: number): string {
  const endBar = startBar + Math.max(1, bars) - 1;
  return startBar === endBar
    ? `小節 ${startBar}`
    : `小節 ${startBar}〜${endBar}`;
}

function formatTempoDisplay(bpm: number, bpmEnd: number | null): string {
  const startStr = bpm.toFixed(6);
  if (bpmEnd === null || bpmEnd === bpm) {
    return startStr;
  }
  const endStr = bpmEnd.toFixed(6);
  const trend = bpmEnd > bpm ? '加速' : '減速';
  return `${startStr} → ${endStr}（${trend}）`;
}

function isSegmentActive(
  currentTime: number,
  startSec: number,
  endSec: number,
  isLast: boolean
): boolean {
  if (currentTime < startSec) {
    return false;
  }
  return isLast ? currentTime <= endSec : currentTime < endSec;
}

export function TimelineTables({
  meterSegments,
  tempoSegments,
  currentTime,
  onSeekTo,
}: TimelineTablesProps) {
  return (
    <div className="timeline-tables">
      <section>
        <h2>拍子タイムテーブル</h2>
        {meterSegments.length === 0 ? (
          <p>解析すると表示されます</p>
        ) : (
          <table className="timeline-table">
            <thead>
              <tr>
                <th>開始</th>
                <th>終了</th>
                <th>長さ</th>
                <th>拍子</th>
                <th>小節</th>
              </tr>
            </thead>
            <tbody>
              {meterSegments.map((seg, index) => {
                const active = isSegmentActive(
                  currentTime,
                  seg.startSec,
                  seg.endSec,
                  index === meterSegments.length - 1
                );
                return (
                  <tr
                    key={`${seg.startSec}-${seg.endSec}-${index}`}
                    className={active ? 'active' : undefined}
                    onClick={() => onSeekTo(seg.startSec)}
                  >
                    <td>{formatPreciseTime(seg.startSec)}</td>
                    <td>{formatPreciseTime(seg.endSec)}</td>
                    <td>{formatDuration(seg.startSec, seg.endSec)}</td>
                    <td>{`${seg.numerator}/${seg.denominator}`}</td>
                    <td>{formatBarRange(seg.startBar, seg.bars)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>テンポタイムテーブル</h2>
        {tempoSegments.length === 0 ? (
          <p>解析すると表示されます</p>
        ) : (
          <table className="timeline-table">
            <thead>
              <tr>
                <th>開始</th>
                <th>終了</th>
                <th>長さ</th>
                <th>BPM</th>
              </tr>
            </thead>
            <tbody>
              {tempoSegments.map((seg, index) => {
                const active = isSegmentActive(
                  currentTime,
                  seg.startSec,
                  seg.endSec,
                  index === tempoSegments.length - 1
                );
                return (
                  <tr
                    key={`${seg.startSec}-${seg.endSec}-${index}`}
                    className={active ? 'active' : undefined}
                    onClick={() => onSeekTo(seg.startSec)}
                  >
                    <td>{formatPreciseTime(seg.startSec)}</td>
                    <td>{formatPreciseTime(seg.endSec)}</td>
                    <td>{formatDuration(seg.startSec, seg.endSec)}</td>
                    <td>{formatTempoDisplay(seg.bpm, seg.bpmEnd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
