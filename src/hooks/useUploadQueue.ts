// [役割] アップロードの順番待ち（曲がサーバーにできてから送る）
import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { ApiStatus } from "../domain/app-state";
import type { AssetKind, SelectableStemPart, SongProject } from "../domain/music";
import { fetchAssetSignedUrl, uploadAssetToServer } from "../lib/api";

export type PendingUpload = { localId: string; file: File; kind: AssetKind; part?: SelectableStemPart };

type Options = {
  apiSongReady: boolean;
  apiSongIdRef: MutableRefObject<string | null>;
  authToken: string | null;
  setProject: Dispatch<SetStateAction<SongProject>>;
  setAudioUrl: (url: string) => void;
  setStemUrls: Dispatch<SetStateAction<Record<string, string>>>;
  setAssetPreviewUrls: Dispatch<SetStateAction<Record<string, string>>>;
  setApiNotice: (message: string) => void;
  setApiStatus: Dispatch<SetStateAction<ApiStatus>>;
};

/**
 * Files picked before the API song exists are queued and uploaded once it is ready.
 * After each upload the local placeholder asset is replaced by the server asset and a signed playback URL.
 * Failed items go back to the front of the queue.
 */
export function useUploadQueue(options: Options) {
  const { apiSongReady, apiSongIdRef, authToken, setProject, setAudioUrl, setStemUrls, setAssetPreviewUrls, setApiNotice, setApiStatus } = options;
  const pendingUploadsRef = useRef<PendingUpload[]>([]);
  const [pendingUploadVersion, setPendingUploadVersion] = useState(0);
  const uploadInFlightRef = useRef(false);

  useEffect(() => {
    if (!apiSongReady || !apiSongIdRef.current || uploadInFlightRef.current || pendingUploadsRef.current.length === 0) return;
    const controller = new AbortController();
    const queued = pendingUploadsRef.current.splice(0);
    uploadInFlightRef.current = true;
    const upload = async () => {
      const failed: PendingUpload[] = [];
      for (const item of queued) {
        try {
          const result = await uploadAssetToServer(apiSongIdRef.current!, item, authToken, controller.signal);
          if (!result.ok) {
            setApiNotice(result.error);
            throw new Error("asset upload failed");
          }
          const uploadedAsset = result.asset;
          if (!uploadedAsset?.id) throw new Error("asset response invalid");
          const playbackUrl = await fetchAssetSignedUrl(apiSongIdRef.current!, uploadedAsset.id, authToken, controller.signal);
          const part = item.part;
          if (part && playbackUrl) setStemUrls((current) => ({ ...current, [part]: playbackUrl }));
          if (!part && item.kind === "audio" && playbackUrl) setAudioUrl(playbackUrl);
          if (!part && item.kind === "image" && playbackUrl) {
            setAssetPreviewUrls((current) => ({ ...current, [uploadedAsset.id]: playbackUrl }));
          }
          setProject((current) => {
            if (part) {
              const local = current.stems.find((asset) => asset.id === item.localId);
              return {
                ...current,
                stems: current.stems.map((asset) =>
                  asset.id === item.localId
                    ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl, part, kind: "audio" as const }
                    : asset,
                ),
                updatedAt: new Date().toISOString(),
              };
            }
            const local = current.assets.find((asset) => asset.id === item.localId);
            return {
              ...current,
              assets: current.assets.map((asset) =>
                asset.id === item.localId ? { ...uploadedAsset, localUrl: playbackUrl ?? local?.localUrl } : asset,
              ),
              sourceAssetId: current.sourceAssetId === item.localId ? uploadedAsset.id : current.sourceAssetId,
              updatedAt: new Date().toISOString(),
            };
          });
        } catch {
          if (!controller.signal.aborted) failed.push(item);
        }
      }
      if (failed.length > 0 && !controller.signal.aborted) setApiStatus("offline");
      if (failed.length > 0) pendingUploadsRef.current.unshift(...failed);
      uploadInFlightRef.current = false;
    };
    void upload();
    return () => {
      controller.abort();
      uploadInFlightRef.current = false;
    };
  }, [apiSongReady, authToken, pendingUploadVersion]);

  const queueUpload = (item: PendingUpload) => {
    pendingUploadsRef.current.push(item);
    setPendingUploadVersion((value) => value + 1);
  };

  return queueUpload;
}
