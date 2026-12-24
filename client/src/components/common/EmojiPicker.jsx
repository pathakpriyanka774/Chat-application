import { lazy, Suspense } from "react";
import { LoaderCircle } from "lucide-react";
import { useUI } from "../../store/ui";

// ~300 KB — only downloaded the first time someone opens the picker.
const Picker = lazy(() => import("emoji-picker-react"));

/**
 * `docked`: fills the panel under the message box. `search: false` on touch screens: its box
 * would call the keyboard back over the panel.
 */
export function EmojiPicker({ onPick, docked = false, search = true }) {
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
        searchDisabled={!search}
        autoFocusSearch={!docked} // docked, typing carries on in the message box
        height={docked ? "100%" : 380}
        width={docked ? "100%" : 330}
      />
    </Suspense>
  );
}
