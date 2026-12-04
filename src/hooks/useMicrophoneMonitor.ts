// [役割] マイクの入力レベル表示
import { useEffect, useRef, useState } from "react";
import { getSharedAudioContext } from "../lib/audio-context";

export type MicStatus = "off" | "requesting" | "ready" | "error";

/**
 * Microphone input level monitor (RMS of the time-domain signal, 0..1).
 * Shares the app-wide AudioContext held in `audioContextRef`.
 */
export function useMicrophoneMonitor(audioContextRef: { current: AudioContext | null }) {
  const [micStatus, setMicStatus] = useState<MicStatus>("off");
  const [micLevel, setMicLevel] = useState(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micFrameRef = useRef<number | null>(null);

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
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const context = getSharedAudioContext(audioContextRef);
      if (!context) throw new Error("AudioContext unavailable");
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
        for (const value of data) {
          const centered = (value - 128) / 128;
          sum += centered * centered;
        }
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

  return { micStatus, micLevel, startMicrophone, stopMicrophone };
}
