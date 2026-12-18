import { useCallback, useEffect, useRef, useState } from "react";

/** Camera for live photos. Off by default, switched off after each capture. */
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [active, setActive] = useState(false);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
  }, []);

  const start = useCallback(async (mode = facing) => {
    stop(); setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: mode, width: { ideal: 1280 } }, audio: false });
      streamRef.current = s;
      const v = videoRef.current;
      if (v) {
        v.srcObject = s;
        await new Promise<void>(r => { if (v.readyState >= 2) r(); else { v.onloadeddata = () => r(); setTimeout(r, 2500); } });
      }
      setActive(true);
      return true;
    } catch (e) {
      setError("Caméra indisponible : autorisez la caméra dans le navigateur. (" + (e as Error).message + ")");
      return false;
    }
  }, [facing, stop]);

  const flip = useCallback(() => { const next = facing === "user" ? "environment" : "user"; setFacing(next); if (active) start(next); }, [facing, active, start]);

  /** Captures a JPEG. Starts the camera if needed and waits for exposure to settle. */
  const capture = useCallback(async (): Promise<Blob> => {
    if (!streamRef.current) { if (!(await start())) throw new Error("Activez la caméra pour prendre la photo."); await new Promise(r => setTimeout(r, 500)); }
    const v = videoRef.current;
    if (!v) throw new Error("Caméra indisponible.");
    const c = document.createElement("canvas");
    c.width = v.videoWidth || 960; c.height = v.videoHeight || 720;
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>(r => c.toBlob(r, "image/jpeg", 0.8));
    if (!blob) throw new Error("La photo n'a pas pu être créée.");
    return blob;
  }, [start]);

  useEffect(() => stop, [stop]);
  return { videoRef, active, error, start, stop, flip, capture, facing };
}
