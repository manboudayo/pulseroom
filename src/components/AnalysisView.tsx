import type { SongProject } from "../domain/music";
import { statusLabel } from "../lib/labels";
import { formatBpm, formatTime } from "../lib/rhythm";

type Props = {
  project: SongProject;
  startAnalysis: () => void;
};

/** 解析ジョブ状態と10秒検証窓の画面。 */
export function AnalysisView({ project, startAnalysis }: Props) {
  return (
    <section className="analysis-layout"><section className="panel"><div className="panel-heading"><div><p className="kicker">ANALYSIS JOB</p><h2>全音源からリズムを検証</h2></div><span className={`badge ${project.rhythm.status === "needs_review" ? "review" : "good"}`}>{statusLabel(project.rhythm.status)}</span></div><div className="analysis-strip"><div><span>対象ソース</span><strong>全体ミックス + 全ステム</strong></div><div><span>BPM保持</span><strong>{formatBpm(project.rhythm.globalBpm)}（丸めなし）</strong></div><div><span>窓の間隔</span><strong>10.000秒</strong></div></div><p className="muted">スネアだけに依存せず、低域・中域・高域、ボーカル、ベース、ギター、ピアノ、ドラム、全体ミックスの候補を統合します。ドラムがない区間は前後の拍グリッドで継続し、検証不能な区間は「要確認」として残します。</p><div className="progress-bar"><span style={{ width: project.rhythm.status === "analyzing" ? "58%" : project.rhythm.status === "queued" ? "14%" : "100%" }} /></div><p className="hint">{project.rhythm.note}</p><button className="primary" onClick={startAnalysis}>解析を再実行</button></section><section className="panel"><div className="panel-heading"><div><p className="kicker">10-SECOND WINDOWS</p><h2>ズレの内訳</h2></div><span className="badge neutral">{project.rhythm.windows.length} windows</span></div><div className="window-list">{project.rhythm.windows.slice(0, 18).map((window) => <div className="window-row" key={window.startSec}><div className="window-time">{formatTime(window.startSec)}<small>– {formatTime(window.endSec)}</small></div><div className="window-bar"><span className={window.status} style={{ width: `${Math.min(100, (window.p95DeviationMs ?? 0) * 8 + 5)}%` }} /></div><div className={`window-status ${window.status}`}>{window.medianDeviationMs?.toFixed(3) ?? "—"} ms</div></div>)}</div><div className="legend"><span><i className="dot pass" /> pass ≤ 5ms</span><span><i className="dot review" /> review</span><span><i className="dot insufficient" /> insufficient</span></div></section></section>
  );
}
