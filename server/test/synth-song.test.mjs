import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderSong } from '../tools/synth-song.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const toolScriptPath = path.resolve(__dirname, '../tools/synth-song.mjs');

describe('synth-song', () => {
  it('1. 4/4・120BPM・2小節 → 小節の長さがちょうど2.000秒、beats が8個', () => {
    const plan = {
      sections: [{ meter: '4/4', bpm: 120, bars: 2 }],
    };
    const { truth, durationSec, pcm } = renderSong(plan, { sampleRate: 48000, seed: 1 });

    assert.equal(truth.bars.length, 2);
    assert.equal(truth.beats.length, 8);

    const bar0Len = truth.bars[0].endSec - truth.bars[0].startSec;
    const bar1Len = truth.bars[1].endSec - truth.bars[1].startSec;
    assert.equal(bar0Len, 2.0);
    assert.equal(bar1Len, 2.0);
    assert.equal(durationSec, 4.0);

    // 最大値が 0.9 に正規化されていることも確認
    let maxVal = 0;
    for (let i = 0; i < pcm.length; i++) {
      if (Math.abs(pcm[i]) > maxVal) maxVal = Math.abs(pcm[i]);
    }
    assert.ok(Math.abs(maxVal - 0.9) < 1e-6);
  });

  it('2. 7/8・140BPM → 小節の長さが 7×30/140 秒', () => {
    const plan = {
      sections: [{ meter: '7/8', bpm: 140, bars: 1 }],
    };
    const { truth, durationSec } = renderSong(plan);

    const expectedBarLen = (7 * 30) / 140; // 1.5秒
    const actualBarLen = truth.bars[0].endSec - truth.bars[0].startSec;

    assert.ok(Math.abs(actualBarLen - expectedBarLen) < 1e-12);
    assert.ok(Math.abs(durationSec - expectedBarLen) < 1e-12);
    assert.equal(truth.beats.length, 7);
  });

  it('3. 120BPM の区間 → 90BPM の区間で、境目の時刻が正確', () => {
    const plan = {
      sections: [
        { meter: '4/4', bpm: 120, bars: 2 }, // 4.0秒
        { meter: '3/4', bpm: 90, bars: 2 },  // 6拍 * (60/90) = 4.0秒
      ],
    };
    const { truth, durationSec } = renderSong(plan);

    assert.equal(truth.tempoSegments.length, 2);
    assert.equal(truth.tempoSegments[0].startSec, 0);
    assert.equal(truth.tempoSegments[0].endSec, 4.0);
    assert.equal(truth.tempoSegments[1].startSec, 4.0);
    assert.ok(Math.abs(truth.tempoSegments[1].endSec - 8.0) < 1e-9);
    assert.ok(Math.abs(durationSec - 8.0) < 1e-9);

    // 2つ目の区間の1拍目（全体で9番目のbeat）の時刻確認
    assert.equal(truth.beats[8].timeSec, 4.0);
    assert.equal(truth.beats[8].bar, 3);
    assert.equal(truth.beats[8].beatInBar, 1);
  });

  it('4. bpmEnd がある区間で、パルス間隔が単調に変わる', () => {
    // 加速（100 -> 200 BPM）: パルス間隔は単調減少
    const accelPlan = {
      sections: [{ meter: '4/4', bpm: 100, bpmEnd: 200, bars: 2 }],
    };
    const accelRes = renderSong(accelPlan);
    const accelIntervals = [];
    for (let i = 1; i < accelRes.truth.beats.length; i++) {
      accelIntervals.push(
        accelRes.truth.beats[i].timeSec - accelRes.truth.beats[i - 1].timeSec
      );
    }
    for (let i = 1; i < accelIntervals.length; i++) {
      assert.ok(
        accelIntervals[i] < accelIntervals[i - 1],
        `Expected interval ${i} (${accelIntervals[i]}) < interval ${i - 1} (${accelIntervals[i - 1]})`
      );
    }

    // 減速（160 -> 80 BPM）: パルス間隔は単調増加
    const decelPlan = {
      sections: [{ meter: '7/8', bpm: 160, bpmEnd: 80, bars: 2 }],
    };
    const decelRes = renderSong(decelPlan);
    const decelIntervals = [];
    for (let i = 1; i < decelRes.truth.beats.length; i++) {
      decelIntervals.push(
        decelRes.truth.beats[i].timeSec - decelRes.truth.beats[i - 1].timeSec
      );
    }
    for (let i = 1; i < decelIntervals.length; i++) {
      assert.ok(
        decelIntervals[i] > decelIntervals[i - 1],
        `Expected interval ${i} (${decelIntervals[i]}) > interval ${i - 1} (${decelIntervals[i - 1]})`
      );
    }
  });

  it('5. WAV ヘッダに書いた長さが実際のデータ長と一致', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synth-song-test-'));
    try {
      const planFile = path.join(tmpDir, 'plan.json');
      const wavFile = path.join(tmpDir, 'out.wav');
      const truthFile = path.join(tmpDir, 'out.truth.json');

      const plan = {
        sections: [{ meter: '5/8', bpm: 150, bars: 2 }],
      };
      fs.writeFileSync(planFile, JSON.stringify(plan), 'utf8');

      execFileSync(process.execPath, [toolScriptPath, planFile, wavFile]);

      assert.ok(fs.existsSync(wavFile));
      assert.ok(fs.existsSync(truthFile));

      const wavBuf = fs.readFileSync(wavFile);
      assert.equal(wavBuf.toString('ascii', 0, 4), 'RIFF');
      assert.equal(wavBuf.toString('ascii', 8, 12), 'WAVE');
      assert.equal(wavBuf.toString('ascii', 12, 16), 'fmt ');
      assert.equal(wavBuf.toString('ascii', 36, 40), 'data');

      const riffChunkSize = wavBuf.readUInt32LE(4);
      const dataChunkSize = wavBuf.readUInt32LE(40);
      const actualDataBytes = wavBuf.length - 44;

      assert.equal(dataChunkSize, actualDataBytes);
      assert.equal(riffChunkSize, 36 + actualDataBytes);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('6. 同じ seed なら同じ pcm', () => {
    const plan = {
      sections: [
        { meter: '7/8', bpm: 135, bars: 2 },
        { meter: '4/4', bpm: 120, bpmEnd: 140, bars: 2 },
      ],
    };

    const resA = renderSong(plan, { seed: 42 });
    const resB = renderSong(plan, { seed: 42 });
    const resDifferentSeed = renderSong(plan, { seed: 99 });

    assert.deepEqual(resA.pcm, resB.pcm);
    assert.notDeepEqual(resA.pcm, resDifferentSeed.pcm);
  });
});
