// [役割] 再生・カウントイン（プリロール）・クリック。クリックは AudioContext の時計で先読み予約する
import { stemCorrection } from "../lib/stem-sync";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { RhythmAnalysis, Section } from "../domain/music";
import { getSharedAudioContext } from "../lib/audio-context";
import { firstBeatAtOrAfter, isDiscontinuous, planClicks, planCountIn, PositionEstimator, smoothContextTime } from "../lib/click-scheduler";

/** Scheduler tick and look-ahead window (context seconds). Short, so seeks and grid changes apply quickly. */
const SCHEDULER_TICK_MS = 25;
const LOOKAHEAD_SEC = 0.12;
/**
 * Right after play() or a seek, Chrome reports <audio>.currentTime advancing for ~30 ms,
 * then holds it until sound really starts (~80 ms measured). Planning waits until this
 * many consecutive readings agree with the clocks within the tolerance below.
 */
const STEADY_READINGS = 3;
const ELEMENT_TOLERANCE_SEC = 0.01;
/** The demo clock advances once per animation frame, so allow a frame and a bit. */
const DEMO_TOLERANCE_SEC = 0.05;
/**
 * Pre-roll before the first count-in beat (context seconds): long enough for play() to
 * make sound (~80 ms) and for STEADY_READINGS ticks, so the first count-in click is planned
 * from a settled position.
 */
const PREROLL_MARGIN_SEC = 0.4;
const STEM_SYNC_INTERVAL_MS = 250;

/** About -66 dB: inaudible, but not the "silent" volume that Chrome handles differently. */
const PREROLL_VOLUME = 0.0005;

/** play() → sound start, measured ~75–82 ms in Chrome; learned per browser and remembered. */
const PLAY_LATENCY_KEY = "pulseroom:play-latency-sec";
const DEFAULT_PLAY_LATENCY_SEC = 0.08;
/** Share of each measured start error applied to the learned latency (smooths ±4 ms jitter). */
const LATENCY_GAIN = 0.35;
/** The start timer wakes this early and waits the rest on the audio clock. */
const SPIN_MS = 20;
function loadPlayLatency(): number {
  try {
    const value = Number(localStorage.getItem(PLAY_LATENCY_KEY));
    return Number.isFinite(value) && value > 0 && value <= 0.25 ? value : DEFAULT_PLAY_LATENCY_SEC;
  } catch {
    return DEFAULT_PLAY_LATENCY_SEC;
  }
}
function savePlayLatency(value: number): void {
  try {
    localStorage.setItem(PLAY_LATENCY_KEY, value.toFixed(4));
  } catch {
    /* storage unavailable: keep the in-memory value */
  }
}

type Options = {
  audioUrl: string | null;
  durationSec: number;
  rhythm: RhythmAnalysis;
  tempoMultiplier: number;
  loopSection: Section | undefined;
  clickEnabled: boolean;
  clickVolume: number;
  countInBeats: 0 | 4 | 8;
  stemUrls: Record<string, string>;
  stemVolumes: Record<string, number>;
  stemMuted: Record<string, boolean>;
  /** Hear the stems instead of the main audio (the main keeps the clock). */
  stemPlayback?: boolean;
  audioContextRef: MutableRefObject<AudioContext | null>;
};

/**
 * Transport for the practice player: main <audio> + stem Audio elements kept in sync,
 * a demo clock when no audio is loaded, count-in, section loop and the beat click.
 */
export function usePlayback(options: Options) {
  const {
    audioUrl,
    durationSec,
    rhythm,
    tempoMultiplier,
    loopSection,
    clickEnabled,
    clickVolume,
    countInBeats,
    stemUrls,
    stemVolumes,
    stemMuted,
    stemPlayback = false,
    audioContextRef,
  } = options;

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlayingDemo, setIsPlayingDemo] = useState(false);
  const [countInActive, setCountInActive] = useState(false);
  const [countInBeat, setCountInBeat] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stemAudioRef = useRef<Record<string, HTMLAudioElement>>({});
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;

  const allStems = () => Object.values(stemAudioRef.current);
  // Stem playback: the stems carry the sound and the main element only keeps the clock (at an
  // inaudible volume, never 0 — see PREROLL_VOLUME). Otherwise the main is heard and stems are not.
  // Read through a ref: timers set up earlier (pre-roll end) must see the current mix, not a stale one.
  const stemsAudible = stemPlayback && Object.keys(stemUrls).length > 0;
  const mixRef = useRef({ stemsAudible, stemMuted, stemVolumes });
  mixRef.current = { stemsAudible, stemMuted, stemVolumes };
  const mainVolume = () => (mixRef.current.stemsAudible ? PREROLL_VOLUME : 1);
  const stemVolume = (part: string) => {
    const mix = mixRef.current;
    return mix.stemsAudible ? (mix.stemMuted[part] ? 0 : (mix.stemVolumes[part] ?? 1)) : PREROLL_VOLUME;
  };

  // Stem audio elements sync (URL, volume, mute, playbackRate)
  useEffect(() => {
    Object.entries(stemUrls).forEach(([part, url]) => {
      const existing = stemAudioRef.current[part];
      if (!existing || existing.src !== url) {
        existing?.pause();
        const element = new Audio(url);
        element.preload = "auto";
        element.volume = stemVolume(part);
        element.playbackRate = tempoMultiplier;
        stemAudioRef.current[part] = element;
      }
    });
    Object.keys(stemAudioRef.current).forEach((part) => {
      if (!stemUrls[part]) {
        stemAudioRef.current[part]?.pause();
        delete stemAudioRef.current[part];
      }
    });
  }, [stemUrls]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = prerollSilentRef.current ? PREROLL_VOLUME : mainVolume();
    Object.entries(stemAudioRef.current).forEach(([part, element]) => {
      const normal = stemVolume(part);
      element.volume = prerollSilentRef.current ? Math.min(normal, PREROLL_VOLUME) : normal;
    });
  }, [stemVolumes, stemMuted, stemsAudible, audioUrl]);

  // Keep stems on the main clock while playing: nudge the rate for small drift, jump for large.
  useEffect(() => {
    if (!isPlayingDemo || !audioUrl) return;
    const timer = window.setInterval(() => {
      const main = audioRef.current;
      if (!main || main.paused) return;
      // The practice view can mount a fresh <audio> (volume 1): keep its volume on the current mix.
      if (!prerollSilentRef.current) main.volume = mainVolume();
      allStems().forEach((element) => {
        if (element.paused || element.readyState < 2) return;
        const { seekToMain, playbackRate } = stemCorrection(element.currentTime - main.currentTime, tempoMultiplier);
        if (seekToMain) element.currentTime = main.currentTime;
        element.playbackRate = playbackRate;
      });
    }, STEM_SYNC_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isPlayingDemo, audioUrl, tempoMultiplier]);

  // Sync playbackRate to real main audio & all stem audio elements
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = tempoMultiplier;
    allStems().forEach((element) => {
      element.playbackRate = tempoMultiplier;
    });
  }, [tempoMultiplier, audioUrl]);

  useEffect(() => () => allStems().forEach((element) => element.pause()), []);

  /** Start one click at AudioContext time `when` (now if omitted). Returns the node so it can be cancelled. */
  const scheduleClickTone = (context: AudioContext, accent: boolean, when = context.currentTime, volume = clickVolume): OscillatorNode => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = accent ? 1320 : 880;
    const level = Math.min(0.8, Math.max(0.01, volume));
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime(accent ? level : level * 0.65, when + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.055);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(when);
    oscillator.stop(when + 0.06);
    oscillator.onended = () => gain.disconnect();
    return oscillator;
  };

  const outputNowOf = (context: AudioContext) => smoothContextTime(context.getOutputTimestamp?.(), performance.now(), context.currentTime);

  // Count-in state lives in refs: its clicks are on the audio clock, React only shows the number.
  const countInRef = useRef<{ timers: number[]; nodes: { node: OscillatorNode; at: number }[]; context: AudioContext } | null>(null);
  /** The song's first beat, already scheduled by the count-in; the beat scheduler adopts it. */
  const prescheduledRef = useRef<{ index: number; node: OscillatorNode | null; at: number } | null>(null);
  /** Expected start of the song, used to learn how long play() takes to make sound. */
  const pendingStartRef = useRef<{ playAt: number; positionSec: number; rate: number } | null>(null);
  /** Seconds between calling play() and the audio position starting to move (learned). */
  const playLatencyRef = useRef(loadPlayLatency());
  /**
   * Pre-roll count-in: the song plays muted from a little before the count-in beats, the
   * beat scheduler clicks beats [fromIndex, toIndex) as the count-in, and the sound comes on
   * at startPos. Count-in and song share one clock, so play() latency cannot shift them.
   */
  const prerollRef = useRef<{ startPos: number; fromIndex: number; toIndex: number; unmuteTimer: number | null } | null>(null);

  // Pre-roll is made inaudible with a tiny volume, not `muted` or 0: Chrome treats a silent
  // element differently and its reported position slips ~19 ms when the sound comes back.
  const prerollSilentRef = useRef(false);
  const setAllMuted = (silent: boolean) => {
    prerollSilentRef.current = silent;
    if (audioRef.current) audioRef.current.volume = silent ? PREROLL_VOLUME : mainVolume();
    Object.entries(stemAudioRef.current).forEach(([part, element]) => {
      const normal = stemVolume(part);
      element.volume = silent ? Math.min(normal, PREROLL_VOLUME) : normal;
    });
  };

  /** End the pre-roll: sound on, count-in display off. */
  const finishPreroll = () => {
    const preroll = prerollRef.current;
    if (preroll?.unmuteTimer) window.clearTimeout(preroll.unmuteTimer);
    prerollRef.current = null;
    setAllMuted(false);
    setCountInActive(false);
    setCountInBeat(0);
  };

  // Beat click: look-ahead scheduling on the AudioContext clock. The song position is read
  // directly from the <audio> element (or the demo clock) every tick, not from React state,
  // whose timeupdate-driven value only changes about 4 times a second.
  useEffect(() => {
    // Runs for the whole play session (the count-in display turning off must not restart it,
    // or the song's first beat after a pre-roll could be cancelled with the old instance).
    if (!isPlayingDemo) return;
    if (!prerollRef.current && (!clickEnabled || clickVolume <= 0)) return;
    const context = getSharedAudioContext(audioContextRef);
    if (!context) return;
    if (context.state === "suspended") void context.resume();
    const beats = rhythm.beatGrid;
    let scheduled = new Set<number>();
    let pending: { node: OscillatorNode; at: number }[] = [];
    let previous: { positionSec: number; contextNow: number } | null = null;
    let steadyCount = 0;
    const estimator = new PositionEstimator();
    const adopted = prescheduledRef.current;
    prescheduledRef.current = null;
    if (adopted) {
      scheduled.add(adopted.index);
      if (adopted.node) pending.push({ node: adopted.node, at: adopted.at });
    }
    // Clicks are scheduled on the output timeline (smoothContextTime), so "not heard yet"
    // is judged against that timeline too, not against context.currentTime.
    const cancelPending = (outputNow: number) => {
      for (const item of pending) if (item.at > outputNow) { try { item.node.stop(0); } catch { /* already stopped */ } }
      pending = [];
    };
    const outputNow = () => outputNowOf(context);
    const tick = () => {
      const element = audioUrl ? audioRef.current : null;
      // While paused or seeking the position is not advancing: drop everything not yet heard,
      // so a click planned for the old position never sounds after a seek or pause.
      if (element && (element.paused || element.seeking || element.readyState < 3)) {
        if (previous) { cancelPending(outputNow()); scheduled = new Set(); previous = null; estimator.reset(); }
        if (steadyCount >= STEADY_READINGS && prerollRef.current) finishPreroll();
        steadyCount = 0;
        return;
      }
      // Read both clocks at the same moment; the context clock is interpolated (see smoothContextTime).
      const readingSec = element ? element.currentTime : currentTimeRef.current;
      const contextNow = outputNow();
      // Plan only once two consecutive readings agree with the clocks: right after play()
      // or a seek the position can sit still for a few ticks, and clicks planned from a
      // frozen position would pile up on the same beat.
      const tolerance = element ? ELEMENT_TOLERANCE_SEC : DEMO_TOLERANCE_SEC;
      const agrees = previous !== null && !isDiscontinuous(previous, readingSec, contextNow, tempoMultiplier, tolerance);
      if (!agrees) {
        // A jump or stall after we were steady invalidates everything scheduled so far
        // (and ends a pre-roll: the user moved the song, the count-in no longer applies).
        if (steadyCount >= STEADY_READINGS) {
          cancelPending(contextNow);
          scheduled = new Set();
          if (prerollRef.current) finishPreroll();
        }
        steadyCount = 0;
        estimator.reset();
      } else {
        steadyCount += 1;
      }
      previous = { positionSec: readingSec, contextNow };
      if (steadyCount < STEADY_READINGS) return;
      // Learn play() latency from how far the song is from where the count-in expected it.
      const expected = pendingStartRef.current;
      if (expected) {
        pendingStartRef.current = null;
        const errorSec = (readingSec - (expected.positionSec + (contextNow - expected.playAt) * expected.rate)) / expected.rate;
        if (Math.abs(errorSec) < 0.25) {
          playLatencyRef.current = Math.min(0.25, Math.max(0, playLatencyRef.current - errorSec * LATENCY_GAIN));
          savePlayLatency(playLatencyRef.current);
        }
      }
      const positionSec = estimator.update(readingSec, contextNow, tempoMultiplier);
      pending = pending.filter((item) => item.at > contextNow - 0.1);
      const preroll = prerollRef.current;
      if (preroll && preroll.unmuteTimer === null) {
        // Sound comes on exactly when the song reaches the chosen start position.
        const delayMs = Math.max(0, ((preroll.startPos - positionSec) / tempoMultiplier) * 1000);
        preroll.unmuteTimer = window.setTimeout(finishPreroll, delayMs);
      }
      const clicksOn = clickEnabled && clickVolume > 0;
      for (const click of planClicks(beats, { positionSec, contextNow, rate: tempoMultiplier, lookaheadSec: LOOKAHEAD_SEC, scheduled })) {
        const isCountIn = preroll !== null && click.index >= preroll.fromIndex && click.index < preroll.toIndex;
        if (preroll && click.index < preroll.fromIndex) continue; // silent pre-roll lead
        if (!isCountIn && !clicksOn) continue;
        pending.push({ node: scheduleClickTone(context, click.accent, click.contextTime, isCountIn && !clicksOn ? 0.5 : undefined), at: click.contextTime });
        if (isCountIn) {
          const number = click.index - preroll.fromIndex + 1;
          window.setTimeout(() => setCountInBeat(number), Math.max(0, (click.contextTime - contextNow) * 1000));
        }
      }
    };
    tick();
    const timer = window.setInterval(tick, SCHEDULER_TICK_MS);
    return () => {
      window.clearInterval(timer);
      cancelPending(outputNow());
    };
  }, [isPlayingDemo, clickEnabled, clickVolume, rhythm.beatGrid, tempoMultiplier, audioUrl]);

  // Demo clock when no audio file is loaded
  useEffect(() => {
    if (!isPlayingDemo || audioUrl) return;
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const delta = ((now - previous) / 1000) * tempoMultiplier;
      previous = now;
      setCurrentTime((prev) => {
        const next = prev + delta;
        if (loopSection && next >= loopSection.endSec) return loopSection.startSec;
        return next >= durationSec ? 0 : next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [isPlayingDemo, audioUrl, tempoMultiplier, durationSec, loopSection]);

  const startPlaybackNow = () => {
    if (audioUrl && audioRef.current) {
      audioRef.current.playbackRate = tempoMultiplier;
      if (!prerollSilentRef.current) audioRef.current.volume = mainVolume();
      void audioRef.current.play();
      allStems().forEach((element) => {
        element.currentTime = audioRef.current?.currentTime ?? currentTime;
        element.playbackRate = tempoMultiplier;
        void element.play();
      });
    }
    setIsPlayingDemo(true);
  };

  const cancelCountIn = () => {
    const preroll = prerollRef.current;
    if (preroll) {
      // Stop the muted pre-roll and put the playhead back where the user started.
      audioRef.current?.pause();
      allStems().forEach((element) => element.pause());
      setIsPlayingDemo(false);
      finishPreroll();
      seekTo(preroll.startPos);
      return;
    }
    const state = countInRef.current;
    if (state) {
      state.timers.forEach((timer) => window.clearTimeout(timer));
      const now = outputNowOf(state.context);
      for (const item of state.nodes) if (item.at > now) { try { item.node.stop(0); } catch { /* already stopped */ } }
    }
    countInRef.current = null;
    prescheduledRef.current = null;
    pendingStartRef.current = null;
    setCountInActive(false);
    setCountInBeat(0);
  };

  const startCountInOrPlay = () => {
    if (countInBeats === 0) {
      startPlaybackNow();
      return;
    }
    const positionSec = audioUrl && audioRef.current ? audioRef.current.currentTime : currentTime;
    const beats = rhythm.beatGrid;
    const toIndex = firstBeatAtOrAfter(beats, positionSec);
    const fromIndex = toIndex - countInBeats;
    const prerollStart = fromIndex >= 0 ? beats[fromIndex].timeSec - PREROLL_MARGIN_SEC * (tempoMultiplier > 0 ? tempoMultiplier : 1) : -1;
    if (fromIndex >= 0 && prerollStart >= 0) {
      prerollRef.current = { startPos: positionSec, fromIndex, toIndex, unmuteTimer: null };
      setAllMuted(true);
      seekTo(prerollStart);
      setCountInBeat(0);
      setCountInActive(true);
      startPlaybackNow();
      return;
    }
    startPredictedCountIn();
  };

  /**
   * Fallback near the start of the song (no room for a pre-roll): count-in on the audio
   * clock, and play() called early by the learned latency so the song's next beat arrives
   * one interval after the last count-in click.
   */
  const startPredictedCountIn = () => {
    const context = getSharedAudioContext(audioContextRef);
    if (!context) {
      startPlaybackNow();
      return;
    }
    if (context.state === "suspended") void context.resume();
    const rate = tempoMultiplier > 0 ? tempoMultiplier : 1;
    const positionSec = audioUrl && audioRef.current ? audioRef.current.currentTime : currentTime;
    const now = outputNowOf(context);
    const plan = planCountIn({
      beats: rhythm.beatGrid,
      positionSec,
      rate,
      count: countInBeats,
      now,
      fallbackIntervalSec: 60 / Math.max(20, rhythm.globalBpm),
      beatsPerBar: rhythm.meter.numerator,
    });
    const audible = clickEnabled && clickVolume > 0;
    const nodes = audible ? plan.clicks.map((click) => ({ node: scheduleClickTone(context, click.accent, click.at), at: click.at })) : [];
    const firstNode = audible && plan.firstBeat ? scheduleClickTone(context, plan.firstBeat.accent, plan.firstBeat.at) : null;
    if (firstNode && plan.firstBeat) nodes.push({ node: firstNode, at: plan.firstBeat.at });
    const msUntil = (t: number) => Math.max(0, (t - now) * 1000);
    const timers = plan.clicks.map((click, k) => window.setTimeout(() => setCountInBeat(k + 1), msUntil(click.at)));
    const callPlayAt = plan.playAt - playLatencyRef.current;
    timers.push(window.setTimeout(() => {
      // Timers fire several ms late at random; wake early and wait out the rest precisely.
      while (outputNowOf(context) < callPlayAt) { /* at most SPIN_MS */ }
      prescheduledRef.current = plan.firstBeat ? { index: plan.firstBeat.index, node: firstNode, at: plan.firstBeat.at } : null;
      pendingStartRef.current = { playAt: plan.playAt, positionSec, rate };
      countInRef.current = null;
      setCountInActive(false);
      setCountInBeat(0);
      startPlaybackNow();
    }, Math.max(0, msUntil(callPlayAt) - SPIN_MS)));
    countInRef.current = { timers, nodes, context };
    setCountInActive(true);
  };

  const togglePlayback = () => {
    if (countInActive || countInRef.current || prerollRef.current) {
      cancelCountIn();
      return;
    }
    if (audioUrl && audioRef.current) {
      if (!audioRef.current.paused) {
        audioRef.current.pause();
        allStems().forEach((element) => element.pause());
        setIsPlayingDemo(false);
        return;
      }
      startCountInOrPlay();
      return;
    }
    if (isPlayingDemo) {
      setIsPlayingDemo(false);
      return;
    }
    startCountInOrPlay();
  };

  const seekTo = (nextTime: number) => {
    const clamped = Math.max(0, Math.min(durationSec, nextTime));
    setCurrentTime(clamped);
    if (audioRef.current) audioRef.current.currentTime = clamped;
    allStems().forEach((element) => {
      element.currentTime = clamped;
    });
  };

  // <audio> events from the practice view
  const onAudioTimeUpdate = (time: number) => {
    setCurrentTime(time);
    if (loopSection && time >= loopSection.endSec && audioRef.current) {
      audioRef.current.currentTime = loopSection.startSec;
      allStems().forEach((element) => {
        element.currentTime = loopSection.startSec;
      });
    }
  };
  const onAudioEnded = () => {
    setIsPlayingDemo(false);
    allStems().forEach((element) => element.pause());
  };

  const isPlaying = isPlayingDemo || Boolean(audioUrl && audioRef.current && !audioRef.current.paused);

  return {
    audioRef,
    currentTime,
    isPlaying,
    countInActive,
    countInBeat,
    togglePlayback,
    seekTo,
    onAudioTimeUpdate,
    onAudioEnded,
  };
}
