import { useCallback, useEffect, useRef, useState } from "react";

const Recognition = typeof window === "undefined" ? null : window.SpeechRecognition || window.webkitSpeechRecognition;
export const canDictate = Boolean(Recognition);

export const LANGUAGES = [
  ["en-IN", "English (India)"], ["hi-IN", "हिन्दी"], ["en-US", "English (US)"], ["en-GB", "English (UK)"],
  ["bn-IN", "বাংলা"], ["mr-IN", "मराठी"], ["te-IN", "తెలుగు"], ["ta-IN", "தமிழ்"], ["gu-IN", "ગુજરાતી"],
  ["kn-IN", "ಕನ್ನಡ"], ["ml-IN", "മലയാളം"], ["pa-IN", "ਪੰਜਾਬੀ"], ["ur-IN", "اردو"],
  ["es-ES", "Español"], ["fr-FR", "Français"], ["de-DE", "Deutsch"], ["pt-BR", "Português"], ["ar-SA", "العربية"],
];
const LANG = "chitchat-voice-lang";
export const savedLanguage = () => {
  const codes = LANGUAGES.map(([c]) => c);
  const kept = localStorage.getItem(LANG);
  if (codes.includes(kept)) return kept;
  return codes.find((c) => c === navigator.language) || codes.find((c) => c.slice(0, 2) === navigator.language?.slice(0, 2)) || "en-US";
};
export const saveLanguage = (code) => localStorage.setItem(LANG, code);

/** Can this browser recognise the language itself, without sending the audio anywhere? */
export async function worksOnDevice(lang) {
  try {
    return (await Recognition.available({ langs: [lang], processLocally: true })) === "available";
  } catch {
    return false;
  }
}

const ERRORS = {
  "not-allowed": "Allow microphone access in your browser to write by voice.",
  "service-not-allowed": "Allow microphone access in your browser to write by voice.",
  "audio-capture": "No microphone was found.",
  network: "Your browser's speech service can't be reached. Check your connection.",
  "language-not-supported": "Your browser can't recognise this language.",
};

/** Speech to text with the browser's recogniser. onText gets each finished phrase. */
export function useDictation({ lang, onText, onError }) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const rec = useRef(null);
  const cb = useRef({});
  cb.current = { onText, onError };

  const stop = useCallback(() => {
    const r = rec.current;
    rec.current = null;
    setListening(false);
    setInterim("");
    r?.stop(); // a phrase that's still being recognised arrives after this
  }, []);

  const start = useCallback(async () => {
    if (!Recognition || rec.current) return;
    const r = new Recognition();
    rec.current = r;
    setListening(true);
    const local = await worksOnDevice(lang);
    if (rec.current !== r) return; // stopped meanwhile
    if (local) r.processLocally = true;
    r.lang = lang;
    r.interimResults = true;
    r.continuous = !/Android/i.test(navigator.userAgent); // Android repeats phrases in this mode
    let quickEnds = 0;
    let startedAt = 0;
    r.onstart = () => (startedAt = Date.now());
    r.onresult = (e) => {
      let partial = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const said = e.results[i][0].transcript;
        if (e.results[i].isFinal) cb.current.onText(said.trim());
        else partial += said;
      }
      if (rec.current === r) setInterim(partial.trim());
    };
    r.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      if (rec.current === r) stop();
      cb.current.onError(ERRORS[e.error] || "Voice typing stopped unexpectedly.");
    };
    // Browsers stop by themselves after a pause; keep going until the user stops.
    r.onend = () => {
      if (rec.current !== r) return;
      quickEnds = Date.now() - startedAt < 500 ? quickEnds + 1 : 0;
      if (quickEnds > 3) return stop();
      try {
        r.start();
      } catch {
        stop();
      }
    };
    try {
      r.start();
    } catch {
      stop();
    }
  }, [lang, stop]);

  useEffect(() => stop, [stop, lang]);
  return { listening, interim, start, stop };
}
