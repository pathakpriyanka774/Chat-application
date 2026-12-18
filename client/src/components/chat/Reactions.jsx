import { useChat } from "../../store/chat";
import { toast } from "../../store/toast";

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🔥"];

export function Reactions({ message, me, names }) {
  const groups = new Map();
  for (const r of message.reactions) {
    const g = groups.get(r.emoji) || { emoji: r.emoji, users: [] };
    g.users.push(r.user);
    groups.set(r.emoji, g);
  }
  return (
    <div className="reactions">
      {[...groups.values()].map((g) => {
        const mine = g.users.includes(me);
        const who = g.users.map((u) => (u === me ? "You" : names[u] || "Someone")).join(", ");
        return (
          <button
            key={g.emoji}
            className={`reaction ${mine ? "mine" : ""}`}
            aria-pressed={mine}
            title={who}
            aria-label={`${g.emoji} ${g.users.length}: ${who}`}
            onClick={() => useChat.getState().toggleReaction(message, g.emoji).catch((e) => toast.error("Reaction not saved", e.message))}
          >
            <span>{g.emoji}</span>
            {g.users.length}
          </button>
        );
      })}
    </div>
  );
}
