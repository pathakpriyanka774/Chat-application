import { PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from "lucide-react";
import { callSummary } from "../../lib/call-text";
import { formatTime } from "../../lib/format";
import { useCall } from "../../store/call";
import { peerOf, useChat } from "../../store/chat";

/** A call in the chat's timeline, on the caller's side, with a way to call back. */
export function CallEntry({ m, me, convId, closed }) {
  const mine = m.sender?._id === me;
  const peer = useChat((s) => (s.conversations[convId] ? peerOf(s.conversations[convId], me) : null));
  const { title, detail, missed } = callSummary(m.call, mine);
  const Icon = missed ? PhoneMissed : m.call.kind === "video" ? Video : mine ? PhoneOutgoing : PhoneIncoming;
  const callBack = () => useCall.getState().start({ conversationId: convId, peer }, m.call.kind);
  return (
    <div className={`msg-call-row${mine ? " is-mine" : ""}`} id={`m-${m._id}`}>
      <div className={`msg-call${missed ? " is-missed" : ""}`}>
        <span className="msg-call-icon" aria-hidden="true">
          <Icon size={18} />
        </span>
        <span className="msg-call-text">
          <strong>{title}</strong>
          <small>
            {detail && `${detail}, `}
            <time dateTime={m.createdAt}>{formatTime(m.createdAt)}</time>
          </small>
        </span>
        {!closed && peer?._id && (
          <button type="button" className="msg-call-back" onClick={callBack}>
            Call back
          </button>
        )}
      </div>
    </div>
  );
}
