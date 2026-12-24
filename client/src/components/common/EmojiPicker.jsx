import { lazy, Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import { useUI } from "../../store/ui";

// ~300 KB — only downloaded the first time someone opens the picker.
const Picker = lazy(() => import("emoji-picker-react"));

/** `docked`: fills a panel in place of the keyboard (Android), without a search box (it would call the keyboard back). */
export function EmojiPicker({ onPick, docked = false }) {
  const theme = useUI((s) => s.theme);
  const resolved = theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
  return (
    <Suspense fallback={<div className={`emoji-loading${docked ? " is-docked" : ""}`}><LoaderCircle className="spinner" size={22} /></div>}>
      <Picker
        onEmojiClick={(e) => onPick(e.emoji)}
        theme={resolved}
        lazyLoadEmojis
        emojiStyle="native"
        previewConfig={{ showPreview: false }}
        skinTonesDisabled
        searchDisabled={docked}
        height={docked ? "100%" : 380}
        width={docked ? "100%" : 330}
      />
    </Suspense>
  );
}
