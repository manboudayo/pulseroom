import { useEffect, useMemo, useRef, useState } from "react";
import type { AssetKind, Section, SongProject } from "../domain/music";
import type { SelectableStemPart } from "../lib/labels";
import { createDemoAnalysis } from "../lib/rhythm";

type Options = {
  project: SongProject;
  updateProject: (patch: Partial<SongProject>) => void;
  loopSection: Section | undefined;
};

/**
 * Owns every audio-side runtime resource: the click oscillator, playback timer,
 * count-in, stem HTMLAudio elements and the microphone analyser.
 * The refs and effects are the same as the previous inline implementation, only
 * relocated so that App.tsx no longer carries transport lifecycle code.
 */
export function usePracticeAudio({ project, updateProject, loopSection }: Options) {
  const [clickEnabled, setClickEnabled] = useState(true);
  const [clickVolume, setClickVolume] = useState(0.28);
  const [countInBeats, setCountInBeats] = useState<0 | 4 | 8>(4);
  const [countInActive, setCountInActive] = useState(false);
  const [countInBeat, setCountInBeat] = useState(0);
  const [tempoMultiplier, setTempoMultiplier] = useState(1);
  const [stemVolumes, setStemVolumes] = useState<Record<string, number>>({ vocal: 1, drums: 1, bass: 1, guitar: 1, piano: 1, synth: 1, strings: 1, other: 1 });
  const [stemUrls, setStemUrls] = useState<Record<string, string>>({});
  const [liveFollowEnabled, setLiveFollowEnabled] = useState(false);
  const [micStatus, setMicStatus] = useState<"off" | "requesting" | "ready" | "error">("off");
  const [micLevel, setMicLevel] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlayingDemo, setIsPlayingDemo] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const stemAudioRef = useRef<Record<string, HTMLAudioElement>>({});
  const audioContextRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micFrameRef = useRef<number | null>(null);
  const lastBeatRef = useRef(-1);

  const stopMicrophone = () => {
    if (micFrameRef.current !== null) cancelAnimationFrame(micFrameRef.current);
    micFrameRef.current = null;
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    micAnalyserRef.current = null;
    setMicLevel(0);
    setMicStatus("off");
  };

  const startMicrophone = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicStatus("error");
      return;
    }
    setMicStatus("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error("AudioContext unavailable");
      const context = audioContextRef.current ?? new AudioContextClass();
      audioContextRef.current = context;
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      micStreamRef.current = stream;
      micAnalyserRef.current = analyser;
      setMicStatus("ready");
      const data = new Uint8Array(analyser.fftSize);
      const sample = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const value of data) { const centered = (value - 128) / 128; sum += centered * centered; }
        setMicLevel(Math.min(1, Math.sqrt(sum / data.length) * 3));
        micFrameRef.current = requestAnimationFrame(sample);
      };
      sample();
    } catch {
      stopMicrophone();
      setMicStatus("error");
    }
  };

  useEffect(() => () => stopMicrophone(), []);

  useEffect(() => {
    Object.entries(stemUrls).forEach(([part, url]) => {
      const existing = stemAudioRef.current[part];
      if (!existing || existing.src !== url) {
        existing?.pause();
        const audio = new Audio(url);
        audio.preload = "auto";
        audio.volume = stemVolumes[part] ?? 1;
        stemAudioRef.current[part] = audio;
      }
    });
    Object.entries(stemVolumes).forEach(([part, volume]) => {
      const audio = stemAudioRef.current[part];
      if (audio) audio.volume = volume;
    });
  }, [stemUrls, stemVolumes]);

  const playClick = () => {
    const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = audioContextRef.current ?? new AudioContextClass();
    audioContextRef.current = context;
    void context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = 1047;
    gain.gain.setValueAtTime(clickVolume, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.075);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.08);
  };

  const currentBeat = useMemo(() => project.rhythm.beatGrid.reduce((last, beat, index) => beat.timeSec <= currentTime ? index : last, -1), [currentTime, project.rhythm.beatGrid]);

  useEffect(() => {
    if (!clickEnabled || currentBeat < 0 || currentBeat === lastBeatRef.current) return;
    lastBeatRef.current = currentBeat;
    playClick();
  }, [clickEnabled, currentBeat]);

  const beatDurationSec = 60 / Math.max(1, project.rhythm.globalBpm * tempoMultiplier);

  useEffect(() => {
    if (!isPlayingDemo || countInActive) return;
    const timer = window.setInterval(() => setCurrentTime((value) => {
      const next = value + 0.05 * tempoMultiplier;
      if (loopSection && next >= loopSection.endSec) return loopSection.startSec;
      if (next >= project.durationSec) {
        setIsPlayingDemo(false);
        return project.durationSec;
      }
      return next;
    }), 50);
    return () => window.clearInterval(timer);
  }, [isPlayingDemo, countInActive, loopSection, project.durationSec, tempoMultiplier]);

  useEffect(() => {
    if (!isPlayingDemo || !countInActive) return;
    if (clickEnabled) playClick();
    setCountInBeat(1);
    const timer = window.setInterval(() => {
      setCountInBeat((value) => {
        if (value >= countInBeats) {
          setCountInActive(false);
          setCurrentTime(0);
          if (audioRef.current) {
            void audioRef.current.play();
            setIsPlayingDemo(false);
          } else {
            Object.values(stemAudioRef.current).forEach((audio) => void audio.play());
          }
          return 0;
        }
        if (clickEnabled) playClick();
        return value + 1;
      });
    }, beatDurationSec * 1000);
    return () => window.clearInterval(timer);
  }, [isPlayingDemo, countInActive, countInBeats, beatDurationSec, clickEnabled]);

  const setDemoMeter = (numerator: 3 | 4 | 6, denominator: 4 | 8) => {
    updateProject({ rhythm: { ...createDemoAnalysis(project.durationSec, project.rhythm.globalBpm, project.rhythm.sampleRate, numerator, denominator), status: "needs_review", note: "デモ拍子を切り替えました。実音源では解析結果から拍子候補を提示し、ユーザーが確認できるようにします。" } });
    setCurrentTime(0);
    setIsPlayingDemo(false);
    setCountInActive(false);
  };

  const importAudio = (file: File) => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const localUrl = URL.createObjectURL(file);
    setAudioUrl(localUrl);
    const asset = { id: `asset-${Date.now()}`, name: file.name, kind: "audio" as AssetKind, mimeType: file.type || "audio/*", bytes: file.size, localUrl };
    updateProject({ assets: [...project.assets, asset], sourceAssetId: asset.id });
  };

  const importStem = (part: SelectableStemPart, file: File) => {
    const localUrl = URL.createObjectURL(file);
    const stem = { id: `stem-${Date.now()}-${part}`, name: file.name, kind: "audio" as const, mimeType: file.type || "audio/*", bytes: file.size, localUrl, part };
    setStemUrls((current) => ({ ...current, [part]: localUrl }));
    updateProject({ stems: [...project.stems.filter((item) => item.part !== part), stem] });
  };

  const togglePlayback = () => {
    const stemTracks = Object.values(stemAudioRef.current);
    if (audioRef.current) {
      if (audioRef.current.paused) {
        if (countInBeats > 0 && currentTime === 0) {
          setCountInActive(true);
          setCountInBeat(0);
          setIsPlayingDemo(true);
        } else {
          audioRef.current.currentTime = currentTime;
          stemTracks.forEach((audio) => { audio.currentTime = currentTime; void audio.play(); });
          void audioRef.current.play();
        }
      } else {
        audioRef.current.pause();
        stemTracks.forEach((audio) => audio.pause());
        setCountInActive(false);
        setIsPlayingDemo(false);
      }
    } else if (stemTracks.length > 0) {
      if (isPlayingDemo) {
        stemTracks.forEach((audio) => audio.pause());
        setCountInActive(false);
        setIsPlayingDemo(false);
      } else {
        setCountInActive(countInBeats > 0 && currentTime === 0);
        setCountInBeat(0);
        stemTracks.forEach((audio) => { audio.currentTime = currentTime; if (countInBeats === 0 || currentTime > 0) void audio.play(); });
        setIsPlayingDemo(true);
      }
    } else if (isPlayingDemo) {
      setCountInActive(false);
      setCountInBeat(0);
      setIsPlayingDemo(false);
    } else {
      setCountInActive(countInBeats > 0 && currentTime === 0);
      setCountInBeat(0);
      setIsPlayingDemo(true);
    }
  };

  return {
    currentBeat,
    clickEnabled,
    setClickEnabled,
    clickVolume,
    setClickVolume,
    countInBeats,
    setCountInBeats,
    countInActive,
    setCountInActive,
    countInBeat,
    setCountInBeat,
    tempoMultiplier,
    setTempoMultiplier,
    stemVolumes,
    setStemVolumes,
    stemUrls,
    setStemUrls,
    liveFollowEnabled,
    setLiveFollowEnabled,
    micStatus,
    micLevel,
    currentTime,
    setCurrentTime,
    isPlayingDemo,
    setIsPlayingDemo,
    audioUrl,
    setAudioUrl,
    audioRef,
    stemAudioRef,
    startMicrophone,
    stopMicrophone,
    setDemoMeter,
    importAudio,
    importStem,
    togglePlayback,
  };
}

export type PracticeAudio = ReturnType<typeof usePracticeAudio>;
