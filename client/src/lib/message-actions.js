import { Bookmark, Copy, MessageSquareReply, Pencil, Pin, PinOff, Reply } from "lucide-react";
import { useChat } from "../store/chat";
import { sourceOf, useSaved } from "../store/saved";
import { toast } from "../store/toast";
import { useUI } from "../store/ui";
import { isEmojiOnly } from "./text";

export const copyText = (text) =>
  navigator.clipboard
    ?.writeText(text)
    .then(() => toast.success("Copied to clipboard"))
    .catch(() => toast.error("Couldn't copy that"));

/** What can be done with a message, as menu items. Whatever isn't possible is false. */
export function messageActions(m, { me, convId, composerKey, inThread, closed, pinned, canPin }) {
  const chat = useChat.getState;
  const emojiOnly = !m.attachments.length && !m.replyTo && isEmojiOnly(m.text);
  return {
    reply: !closed && { icon: Reply, label: "Reply", onClick: () => chat().setReply(composerKey, m) },
    thread: !inThread && !closed && { icon: MessageSquareReply, label: "Reply in thread", onClick: () => useUI.getState().openThread(m._id) },
    edit: m.sender?._id === me && Boolean(m.text) && !closed && { icon: Pencil, label: "Edit", onClick: () => chat().setEditing(composerKey, m) },
    pin: canPin && !inThread && !closed && {
      icon: pinned ? PinOff : Pin,
      label: pinned ? "Unpin" : "Pin message",
      onClick: () =>
        chat()
          .togglePin(m)
          .then((on) => toast.success(on ? "Message pinned" : "Message unpinned"))
          .catch((e) => toast.error("Couldn't change the pin", e.message)),
    },
    save: !emojiOnly && {
      icon: Bookmark,
      label: "Save",
      onClick: () => useSaved.getState().saveFromChat({ attachments: m.attachments, text: m.text, source: sourceOf(m, convId) }),
    },
    copy: Boolean(m.text) && { icon: Copy, label: "Copy text", onClick: () => copyText(m.text) },
  };
}
