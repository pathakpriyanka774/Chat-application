import { MessagesSquare } from "lucide-react";
import { useAuth } from "../../store/auth";

export function EmptyChat({ loading }) {
  const name = useAuth((s) => s.user?.displayName?.split(" ")[0]);
  return (
    <div className="empty-chat topo">
      {!loading && (
        <div className="empty-chat-card">
          <div className="contour-mark" aria-hidden="true">
            <MessagesSquare size={28} />
          </div>
          <h2>Hi {name}, pick a conversation</h2>
          <p>Choose a chat from the list, or start a new one with the pencil button. Everything syncs in real time.</p>
          <ul className="shortcuts">
            <li>
              <kbd>Enter</kbd> send
            </li>
            <li>
              <kbd>Shift</kbd> + <kbd>Enter</kbd> new line
            </li>
            <li>
              <kbd>↑</kbd> edit last message
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
