import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { RhythmAnalysis, Section } from "../domain/music";
import { getSharedAudioContext } from "../lib/audio-context";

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
  const lastBeatRef = useRef(-1);

  const allStems = () => Object.values(stemAudioRef.current);

  const currentBeat = useMemo(
    () => rhythm.beatGrid.reduce((last, beat, index) => (beat.timeSec <= currentTime ? index : last), -1),
    [currentTime, rhythm.beatGrid],
  );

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

  const playClickTone = (accent: boolean) => {
    if (!clickEnabled || clickVolume <= 0) return;
    const context = getSharedAudioContext(audioContextRef);
    if (!context) return;
    if (context.state === "suspended") void context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = accent ? 1320 : 880;
    const now = context.currentTime;
    const level = Math.min(0.8, Math.max(0.01, clickVolume));
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(accent ? level : level * 0.65, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.06);
  };

  // Click on every new beat while playing
  useEffect(() => {
    if (currentBeat >= 0 && currentBeat !== lastBeatRef.current && (isPlayingDemo || !audioRef.current?.paused)) {
      lastBeatRef.current = currentBeat;
      const marker = rhythm.beatGrid[currentBeat];
      if (marker) playClickTone(marker.beatInBar === 0);
    }
  }, [currentBeat, isPlayingDemo, clickEnabled, clickVolume, rhythm.beatGrid]);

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
    lastBeatRef.current = -1;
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
