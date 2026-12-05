// [役割] 画面: 拍子・テンポのタイムテーブルを手で直す（区切りの追加・削除、拍子とBPMの変更）
import { useMemo, useState } from 'react';
import { METER_OPTIONS } from "../lib/meters";
import { formatPreciseTime } from './TimelineTables';
import { mergeSevenEighths } from "../lib/meter-merge";
import { suspectMeterRows } from "../lib/meter-suspects";
import { lockMeter } from "../lib/meter-lock";
import { lockTempo } from "../lib/tempo-lock";
import { barsFromGrid, meterRowsFromBars, mergeBars, splitBar, swapUnit, unitTwin, type BarInfo } from "../lib/bar-edit";

export interface MeterRow {
  startSec: number;
  numerator: number;
  denominator: number;
}

export interface TempoRow {
  startSec: number;
  bpm: number;
  bpmEnd: number | null;
}

export interface TimelineEditorProps {
  meterRows: MeterRow[];
  tempoRows: TempoRow[];
  autoMeterRows: MeterRow[];
  autoTempoRows: TempoRow[];
  currentTime: number;
  /** 曲の長さ（最後の行の小節数を数えるのに使う）。分からなければ null */
  durationSec?: number | null;
  firstDownbeatSec?: number | null;
  onChange: (next: { meterRows: MeterRow[]; tempoRows: TempoRow[] }) => void;
  onSeekTo: (sec: number) => void;
}


function parseMeterString(value: string): { numerator: number; denominator: number } {
  const [numStr, denStr] = value.split('/');
  const numerator = Number(numStr);
  const denominator = Number(denStr);
  return {
    numerator: Number.isFinite(numerator) && numerator > 0 ? numerator : 4,
    denominator: Number.isFinite(denominator) && denominator > 0 ? denominator : 4,
  };
}

function findActiveRowIndex(rows: readonly { startSec: number }[], currentTime: number): number {
  if (rows.length === 0) return -1;
  let activeIdx = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].startSec <= currentTime) {
      activeIdx = i;
    } else {
      break;
    }
  }
  return activeIdx;
}

function isProtectedFirstRow(row: { startSec: number }, index: number): boolean {
  return index === 0 || row.startSec <= 0.000001;
}

export function TimelineEditor({
  meterRows,
  tempoRows,
  autoMeterRows,
  autoTempoRows,
  currentTime,
  durationSec = null,
  firstDownbeatSec = null,
  onChange,
  onSeekTo,
}: TimelineEditorProps) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  const [confirmLockTempo, setConfirmLockTempo] = useState(false);

  const [onlyOdd, setOnlyOdd] = useState(false);
  const [splitAt, setSplitAt] = useState<Record<number, number>>({});
  const bars = useMemo(
    () => barsFromGrid(meterRows, tempoRows, firstDownbeatSec ?? meterRows[0]?.startSec ?? 0, durationSec ?? 0),
    [meterRows, tempoRows, firstDownbeatSec, durationSec],
  );
  const applyBars = (next: BarInfo[]) => onChange({ meterRows: meterRowsFromBars(next), tempoRows: tempoRows.map((row) => ({ ...row })) });
  const activeBarIndex = (() => {
    let found = -1;
    bars.forEach((b, i) => { if (b.startSec <= currentTime + 1e-6) found = i; });
    return found;
  })();
  const commonMeter = (() => {
    const count = new Map<string, number>();
    bars.forEach((b) => count.set(`${b.numerator}/${b.denominator}`, (count.get(`${b.numerator}/${b.denominator}`) ?? 0) + 1));
    let best = ''; let n = 0;
    count.forEach((v, k) => { if (v > n) { n = v; best = k; } });
    return best;
  })();

  const activeMeterIndex = findActiveRowIndex(meterRows, currentTime);
  const suspects = suspectMeterRows({ meterRows, tempoRows, firstDownbeatSec: firstDownbeatSec ?? meterRows[0]?.startSec ?? 0 }, durationSec ?? null);
  const activeTempoIndex = findActiveRowIndex(tempoRows, currentTime);

  const emitMeterChange = (nextMeterRows: MeterRow[]) => {
    setConfirmReset(false);
    onChange({
      meterRows: nextMeterRows,
      tempoRows,
    });
  };

  const emitTempoChange = (nextTempoRows: TempoRow[]) => {
    setConfirmReset(false);
    onChange({
      meterRows,
      tempoRows: nextTempoRows,
    });
  };

  // --- 拍子テーブル操作 ---
  const handleMeterStartChange = (index: number, rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) return;

    const updated = meterRows.map((row, i) =>
      i === index ? { ...row, startSec: parsed } : row
    );
    updated.sort((a, b) => a.startSec - b.startSec);
    emitMeterChange(updated);
  };

  const handleMeterValueChange = (index: number, meterStr: string) => {
    const { numerator, denominator } = parseMeterString(meterStr);
    const updated = meterRows.map((row, i) =>
      i === index ? { ...row, numerator, denominator } : row
    );
    emitMeterChange(updated);
  };

  const handleDeleteMeterRow = (index: number) => {
    const target = meterRows[index];
    if (!target || isProtectedFirstRow(target, index)) return;
    const updated = meterRows.filter((_, i) => i !== index);
    emitMeterChange(updated);
  };

  const handleSplitMeterAtCurrent = () => {
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
    const prevIndex = findActiveRowIndex(meterRows, safeTime);
    const prevRow = prevIndex >= 0 ? meterRows[prevIndex] : null;

    const newRow: MeterRow = {
      startSec: safeTime,
      numerator: prevRow ? prevRow.numerator : 4,
      denominator: prevRow ? prevRow.denominator : 4,
    };

    const updated = [...meterRows, newRow].sort((a, b) => a.startSec - b.startSec);
    emitMeterChange(updated);
  };

  // --- テンポテーブル操作 ---
  const handleTempoStartChange = (index: number, rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) return;

    const updated = tempoRows.map((row, i) =>
      i === index ? { ...row, startSec: parsed } : row
    );
    updated.sort((a, b) => a.startSec - b.startSec);
    emitTempoChange(updated);
  };

  const handleTempoBpmChange = (index: number, rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const updated = tempoRows.map((row, i) =>
      i === index ? { ...row, bpm: parsed } : row
    );
    emitTempoChange(updated);
  };

  const handleTempoBpmEndChange = (index: number, rawValue: string) => {
    const trimmed = rawValue.trim();
    if (trimmed === '') {
      const updated = tempoRows.map((row, i) =>
        i === index ? { ...row, bpmEnd: null } : row
      );
      emitTempoChange(updated);
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const updated = tempoRows.map((row, i) =>
      i === index ? { ...row, bpmEnd: parsed } : row
    );
    emitTempoChange(updated);
  };

  const handleDeleteTempoRow = (index: number) => {
    const target = tempoRows[index];
    if (!target || isProtectedFirstRow(target, index)) return;
    const updated = tempoRows.filter((_, i) => i !== index);
    emitTempoChange(updated);
  };

  const handleSplitTempoAtCurrent = () => {
    const safeTime = Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : 0;
    const prevIndex = findActiveRowIndex(tempoRows, safeTime);
    const prevRow = prevIndex >= 0 ? tempoRows[prevIndex] : null;

    const newRow: TempoRow = {
      startSec: safeTime,
      bpm: prevRow ? (prevRow.bpmEnd ?? prevRow.bpm) : 120,
      bpmEnd: null,
    };

    const updated = [...tempoRows, newRow].sort((a, b) => a.startSec - b.startSec);
    emitTempoChange(updated);
  };

  // --- 曲全体を4/4にまとめる（2段階確認。誤検出の拍子変更をまとめて消す） ---
  const handleLockTempo = () => {
    if (!confirmLockTempo) {
      setConfirmLockTempo(true);
      return;
    }
    setConfirmLockTempo(false);
    onChange({ meterRows: meterRows.map((row) => ({ ...row })), tempoRows: lockTempo(tempoRows, durationSec ?? 0) });
  };

  const handleLockFourFour = () => {
    if (!confirmLock) {
      setConfirmLock(true);
      return;
    }
    setConfirmLock(false);
    onChange({ meterRows: lockMeter(meterRows, { numerator: 4, denominator: 4 }), tempoRows: tempoRows.map((row) => ({ ...row })) });
  };

  // --- 自動推定に戻す（2段階確認） ---
  const handleResetToAuto = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    onChange({
      meterRows: autoMeterRows.map((row) => ({ ...row })),
      tempoRows: autoTempoRows.map((row) => ({ ...row })),
    });
  };

  return (
    <div className="timeline-editor">
      <div>
        <button type="button" onClick={handleResetToAuto}>
          {confirmReset ? 'もう一度押すと戻します' : '自動推定に戻す'}
        </button>
        <button type="button" onClick={handleLockFourFour} disabled={meterRows.length < 2}>
          {confirmLock ? 'もう一度押すと全部4/4にします' : '全部4/4にする'}
        </button>
        <button type="button" onClick={handleLockTempo} disabled={tempoRows.length < 2}>
          {confirmLockTempo ? 'もう一度押すとテンポを一定にします' : 'テンポを一定にする'}
        </button>
      </div>

      <section>
        <h2>拍子タイムテーブル</h2>
        <div>
          <button type="button" onClick={handleSplitMeterAtCurrent}>
            今の位置で区切る
          </button>
        </div>

        <table className="timeline-table">
          <thead>
            <tr>
              <th>開始</th>
              <th>拍子</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {meterRows.map((row, index) => {
              const suspect = suspects.get(index);
              const currentMeterValue = `${row.numerator}/${row.denominator}`;
              const hasOption = (METER_OPTIONS as readonly string[]).includes(currentMeterValue);
              const disableDelete = isProtectedFirstRow(row, index);
              const merge = row.numerator === 7 && row.denominator === 8
                ? mergeSevenEighths({ meterRows, tempoRows, firstDownbeatSec: firstDownbeatSec ?? meterRows[0]?.startSec ?? 0 }, index, durationSec)
                : null;

              return (
                <tr
                  key={`meter-${index}-${row.startSec}`}
                  className={index === activeMeterIndex ? 'active' : undefined}
                  onClick={() => onSeekTo(row.startSec)}
                >
                  <td>
                    <div>{formatPreciseTime(row.startSec)}{suspect && <span className="suspect-badge" title={suspect}> 要確認</span>}</div>
                    <input
                      type="number"
                      step="0.000001"
                      min="0"
                      value={row.startSec}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleMeterStartChange(index, e.target.value)}
                    />
                  </td>
                  <td>
                    <select
                      value={currentMeterValue}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleMeterValueChange(index, e.target.value)}
                    >
                      {!hasOption && (
                        <option value={currentMeterValue}>{currentMeterValue}</option>
                      )}
                      {METER_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    {merge && (
                      <button
                        type="button"
                        disabled={!merge.ok}
                        title={merge.ok ? '7/8を2小節ずつ7/4にまとめます（クリックは4分音符ごとになり、間隔は約2倍）' : merge.reason}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (merge.ok) emitMeterChange(merge.meterRows);
                        }}
                      >
                        7/4にまとめる
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={disableDelete}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteMeterRow(index);
                      }}
                    >
                      この行を削除
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>小節ごとの確認（拍の位置はそのまま、小節の区切りだけ直せます）</h2>
        <label>
          <input type="checkbox" checked={onlyOdd} onChange={(e) => setOnlyOdd(e.target.checked)} />
          いつもと違う拍子の小節だけ見る（いつもは {commonMeter || '-'}）
        </label>
        <table className="timeline-table">
          <thead>
            <tr>
              <th>小節</th>
              <th>開始</th>
              <th>拍子</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((bar, i) => {
              const label = `${bar.numerator}/${bar.denominator}`;
              const odd = label !== commonMeter;
              if (onlyOdd && !odd && i !== activeBarIndex) return null;
              const splitK = Math.min(bar.numerator - 1, Math.max(1, splitAt[i] ?? Math.floor(bar.numerator / 2)));
              return (
                <tr key={i} className={i === activeBarIndex ? 'active' : undefined}>
                  <td>{i + 1}</td>
                  <td>
                    <button type="button" onClick={() => onSeekTo(bar.startSec)}>{formatPreciseTime(bar.startSec)}</button>
                  </td>
                  <td>
                    {label}
                    {odd && <span className="suspect-badge"> 違う</span>}
                    {bar.beatTimes.length < bar.numerator && <span> （曲の終わりで途切れ）</span>}
                  </td>
                  <td>
                    {bar.numerator > 1 && (
                      <>
                        <select value={splitK} onChange={(e) => setSplitAt((old) => ({ ...old, [i]: Number(e.target.value) }))}>
                          {Array.from({ length: bar.numerator - 1 }, (_, k) => k + 1).map((k) => (
                            <option key={k} value={k}>{k}拍で</option>
                          ))}
                        </select>
                        <button type="button" onClick={() => applyBars(splitBar(bars, i, splitK))}>分ける</button>
                      </>
                    )}
                    {i + 1 < bars.length && bars[i + 1]!.denominator === bar.denominator && (
                      <button type="button" onClick={() => applyBars(mergeBars(bars, i))}>次とつなぐ</button>
                    )}
                    {unitTwin(bar.numerator, bar.denominator) && (
                      <button type="button" onClick={() => applyBars(swapUnit(bars, i))}>
                        {`${unitTwin(bar.numerator, bar.denominator)!.numerator}/${unitTwin(bar.numerator, bar.denominator)!.denominator}で読む`}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section>
        <h2>テンポタイムテーブル</h2>
        <div>
          <button type="button" onClick={handleSplitTempoAtCurrent}>
            今の位置で区切る
          </button>
        </div>

        <table className="timeline-table">
          <thead>
            <tr>
              <th>開始</th>
              <th>BPM</th>
              <th>終わりのBPM</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {tempoRows.map((row, index) => {
              const disableDelete = isProtectedFirstRow(row, index);

              return (
                <tr
                  key={`tempo-${index}-${row.startSec}`}
                  className={index === activeTempoIndex ? 'active' : undefined}
                  onClick={() => onSeekTo(row.startSec)}
                >
                  <td>
                    <div>{formatPreciseTime(row.startSec)}</div>
                    <input
                      type="number"
                      step="0.000001"
                      min="0"
                      value={row.startSec}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleTempoStartChange(index, e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      value={row.bpm}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleTempoBpmChange(index, e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      type="number"
                      step="0.000001"
                      min="0.000001"
                      placeholder="一定"
                      value={row.bpmEnd ?? ''}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleTempoBpmEndChange(index, e.target.value)}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      disabled={disableDelete}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteTempoRow(index);
                      }}
                    >
                      削除
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </div>
  );
}
