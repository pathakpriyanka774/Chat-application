import { Bookmark } from "lucide-react";
import { useSaved } from "../../store/saved";

/** Bookmark button for a file or link shared in a chat. Filled once it's in Saved. */
export function SaveButton({ attachment, link, source, className = "icon-btn sm", size = 16 }) {
  const saved = useSaved((s) => s.items.some((i) => (attachment ? i.att?.url === attachment.url : i.url === link)));
  return (
    <button
      type="button"
      className={`save-btn ${className}`}
      aria-label={saved ? "Already in Saved" : "Save"}
      title={saved ? "Already in Saved" : "Save"}
      onClick={(e) => {
        e.stopPropagation();
        useSaved.getState().saveFromChat({ attachments: attachment ? [attachment] : [], text: link || "", source });
      }}
    >
      <Bookmark size={size} fill={saved ? "currentColor" : "none"} />
    </button>
  );
}
