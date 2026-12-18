import { lazy, Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import { useUI } from "../../store/ui";

// ~300 KB — only downloaded the first time someone opens the picker.
const Picker = lazy(() => import("emoji-picker-react"));

export function EmojiPicker({ onPick }) {
  const theme = useUI((s) => s.theme);
  const resolved = theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
  return (
    <Suspense fallback={<div className="emoji-loading"><LoaderCircle className="spinner" size={22} /></div>}>
      <Picker
        onEmojiClick={(e) => onPick(e.emoji)}
        theme={resolved}
        lazyLoadEmojis
        emojiStyle="native"
        previewConfig={{ showPreview: false }}
        skinTonesDisabled
        height={380}
        width={330}
      />
    </Suspense>
  );
}
