import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { RhythmAnalysis, Section } from "../domain/music";
import { getSharedAudioContext } from "../lib/audio-context";
import { isDiscontinuous, planClicks, PositionEstimator, smoothContextTime } from "../lib/click-scheduler";

/** Scheduler tick and look-ahead window (context seconds). Short, so seeks and grid changes apply quickly. */
const SCHEDULER_TICK_MS = 25;
const LOOKAHEAD_SEC = 0.12;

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

  // Stem audio elements sync (URL, volume, mute, playbackRate)
  useEffect(() => {
    Object.entries(stemUrls).forEach(([part, url]) => {
      const existing = stemAudioRef.current[part];
      if (!existing || existing.src !== url) {
        existing?.pause();
        const element = new Audio(url);
        element.preload = "auto";
        element.volume = stemMuted[part] ? 0 : (stemVolumes[part] ?? 1);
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
    Object.entries(stemAudioRef.current).forEach(([part, element]) => {
      element.volume = stemMuted[part] ? 0 : (stemVolumes[part] ?? 1);
    });
  }, [stemVolumes, stemMuted]);

  // Sync playbackRate to real main audio & all stem audio elements
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = tempoMultiplier;
    allStems().forEach((element) => {
      element.playbackRate = tempoMultiplier;
    });
  }, [tempoMultiplier, audioUrl]);

  useEffect(() => () => allStems().forEach((element) => element.pause()), []);

  /** Start one click at AudioContext time `when` (now if omitted). Returns the node so it can be cancelled. */
  const scheduleClickTone = (context: AudioContext, accent: boolean, when = context.currentTime): OscillatorNode => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = accent ? 1320 : 880;
    const level = Math.min(0.8, Math.max(0.01, clickVolume));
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

  const playClickTone = (accent: boolean) => {
    if (!clickEnabled || clickVolume <= 0) return;
    const context = getSharedAudioContext(audioContextRef);
    if (!context) return;
    if (context.state === "suspended") void context.resume();
    scheduleClickTone(context, accent);
  };

  // Beat click: look-ahead scheduling on the AudioContext clock. The song position is read
  // directly from the <audio> element (or the demo clock) every tick, not from React state,
  // whose timeupdate-driven value only changes about 4 times a second.
  useEffect(() => {
    if (!isPlayingDemo || countInActive || !clickEnabled || clickVolume <= 0) return;
    const context = getSharedAudioContext(audioContextRef);
    if (!context) return;
    if (context.state === "suspended") void context.resume();
    const beats = rhythm.beatGrid;
    let scheduled = new Set<number>();
    let pending: { node: OscillatorNode; at: number }[] = [];
    let previous: { positionSec: number; contextNow: number } | null = null;
    const estimator = new PositionEstimator();
    // Clicks are scheduled on the output timeline (smoothContextTime), so "not heard yet"
    // is judged against that timeline too, not against context.currentTime.
    const cancelPending = (outputNow: number) => {
      for (const item of pending) if (item.at > outputNow) { try { item.node.stop(0); } catch { /* already stopped */ } }
      pending = [];
    };
    const outputNow = () => smoothContextTime(context.getOutputTimestamp?.(), performance.now(), context.currentTime);
    const tick = () => {
      const element = audioUrl ? audioRef.current : null;
      // While paused or seeking the position is not advancing: drop everything not yet heard,
      // so a click planned for the old position never sounds after a seek or pause.
      if (element && (element.paused || element.seeking || element.readyState < 3)) {
        if (previous) { cancelPending(outputNow()); scheduled = new Set(); previous = null; estimator.reset(); }
        return;
      }
      // Read both clocks at the same moment; the context clock is interpolated (see smoothContextTime).
      const readingSec = element ? element.currentTime : currentTimeRef.current;
      const contextNow = outputNow();
      // Plan only once two consecutive readings agree with the clocks: right after play()
      // or a seek the position can sit still for a few ticks, and clicks planned from a
      // frozen position would pile up on the same beat.
      const steady = previous !== null && !isDiscontinuous(previous, readingSec, contextNow, tempoMultiplier);
      if (!steady) {
        if (previous) cancelPending(contextNow);
        scheduled = new Set();
        estimator.reset();
      }
      previous = { positionSec: readingSec, contextNow };
      if (!steady) return;
      const positionSec = estimator.update(readingSec, contextNow, tempoMultiplier);
      pending = pending.filter((item) => item.at > contextNow - 0.1);
      for (const click of planClicks(beats, { positionSec, contextNow, rate: tempoMultiplier, lookaheadSec: LOOKAHEAD_SEC, scheduled })) {
        pending.push({ node: scheduleClickTone(context, click.accent, click.contextTime), at: click.contextTime });
      }
    };
    tick();
    const timer = window.setInterval(tick, SCHEDULER_TICK_MS);
    return () => {
      window.clearInterval(timer);
      cancelPending(outputNow());
    };
  }, [isPlayingDemo, countInActive, clickEnabled, clickVolume, rhythm.beatGrid, tempoMultiplier, audioUrl]);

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
      void audioRef.current.play();
      allStems().forEach((element) => {
        element.currentTime = audioRef.current?.currentTime ?? currentTime;
        element.playbackRate = tempoMultiplier;
        void element.play();
      });
    }
    setIsPlayingDemo(true);
  };

  const startCountInOrPlay = () => {
    if (countInBeats > 0) {
      setCountInActive(true);
      setCountInBeat(1);
      return;
    }
    startPlaybackNow();
  };

  const togglePlayback = () => {
    if (countInActive) {
      setCountInActive(false);
      setCountInBeat(0);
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

  // Count-in: one click per beat at the (tempo-scaled) BPM, then start playback
  useEffect(() => {
    if (!countInActive || countInBeats === 0) return;
    const beatMs = (60 / Math.max(20, rhythm.globalBpm * tempoMultiplier)) * 1000;
    playClickTone((countInBeat - 1) % rhythm.meter.numerator === 0);
    const timer = window.setTimeout(() => {
      if (countInBeat >= countInBeats) {
        setCountInActive(false);
        setCountInBeat(0);
        startPlaybackNow();
      } else {
        setCountInBeat((prev) => prev + 1);
      }
    }, beatMs);
    return () => window.clearTimeout(timer);
  }, [countInActive, countInBeat, countInBeats, rhythm.globalBpm, rhythm.meter.numerator, tempoMultiplier]);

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
