// [役割] Web Worker から analyzeAudioPcm を呼ぶ窓口（メッセージの受け取り・進み具合と結果の返送・取り消し・異常の通知）
import { AnalysisCancelled, analyzeAudioPcm } from "./analyze-pcm.mjs";

/**
 * Message protocol (host → worker): { type: "analyze", id, pcm: Float32Array, sampleRate } | { type: "cancel", id }
 * worker → host: { type: "progress", id, stage, percent } | { type: "result", id, result } | { type: "error", id, message }
 *                | { type: "cancelled", id }
 * Usage in the Worker file:  self.onmessage = createAnalysisHandler((message) => self.postMessage(message));
 * The host should pass pcm.buffer as a transferable so the samples are not copied.
 */
export function createAnalysisHandler(post) {
  const cancelled = new Set();
  return function handle(eventOrMessage) {
    const message = eventOrMessage && "data" in eventOrMessage ? eventOrMessage.data : eventOrMessage;
    if (message?.type === "cancel") { cancelled.add(message.id); return; }
    if (message?.type !== "analyze") return;
    const { id } = message;
    try {
      const result = analyzeAudioPcm(message.pcm, message.sampleRate, {
        onProgress: ({ stage, percent }) => post({ type: "progress", id, stage, percent }),
        shouldCancel: () => cancelled.has(id),
      });
      post({ type: "result", id, result });
    } catch (error) {
      if (error instanceof AnalysisCancelled) post({ type: "cancelled", id });
      else post({ type: "error", id, message: error instanceof Error ? error.message : "unknown_error" });
    } finally {
      cancelled.delete(id);
    }
  };
}
