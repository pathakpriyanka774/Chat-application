import { useCallback, useEffect, useRef, useState } from "react";

const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

/** Microphone recording with a live level meter (for the waveform while recording). */
export function useVoiceRecorder() {
  const [state, setState] = useState("idle"); // idle | recording
  const [elapsed, setElapsed] = useState(0);
  const [levels, setLevels] = useState([]);
  const ref = useRef({});

  const cleanup = useCallback(() => {
    const r = ref.current;
    cancelAnimationFrame(r.raf);
    clearInterval(r.timer);
    r.stream?.getTracks().forEach((t) => t.stop());
    r.ctx?.close().catch(() => {});
  }, []);

  const start = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || "";
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);

    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    let last = 0;
    const tick = (t) => {
      if (t - last > 80) {
        last = t;
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128) / 128);
        setLevels((l) => [...l.slice(-47), Math.min(1, 0.08 + peak * 2)]);
      }
      ref.current.raf = requestAnimationFrame(tick);
    };
    const started = Date.now();
    ref.current = {
      stream,
      rec,
      chunks,
      ctx,
      started,
      mime: rec.mimeType || mime,
      raf: requestAnimationFrame(tick),
      timer: setInterval(() => setElapsed((Date.now() - started) / 1000), 250),
    };
    rec.start(250);
    setLevels([]);
    setElapsed(0);
    setState("recording");
  }, []);

  const stop = useCallback(
    () =>
      new Promise((resolve) => {
        const r = ref.current;
        if (!r.rec) return resolve(null);
        r.rec.onstop = () => {
          cleanup();
          const type = (r.mime || "audio/webm").split(";")[0];
          resolve({ blob: new Blob(r.chunks, { type }), mime: type, elapsed: (Date.now() - r.started) / 1000 });
          ref.current = {};
          setState("idle");
        };
        r.rec.stop();
      }),
    [cleanup]
  );

  const cancel = useCallback(() => {
    const r = ref.current;
    if (r.rec && r.rec.state !== "inactive") {
      r.rec.onstop = null;
      r.rec.stop();
    }
    cleanup();
    ref.current = {};
    setState("idle");
  }, [cleanup]);

  useEffect(() => cancel, [cancel]);

  const supported = typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && "MediaRecorder" in window;
  return { state, elapsed, levels, start, stop, cancel, supported };
}
