import { Mic, Phone } from "lucide-react";

export function CallsPanel() {
  return (
    <div className="side">
      <header className="side-head">
        <h1>Calls</h1>
      </header>
      <div className="side-scroll calls-empty">
        <div className="contour-mark" aria-hidden="true">
          <Phone size={26} />
        </div>
        <h3>Voice and video calls are on the way</h3>
        <p>Calling isn't available yet. Until then, you can record a voice message from any chat.</p>
        <span className="tag">
          <Mic size={13} /> Tap the mic in any chat
        </span>
      </div>
    </div>
  );
}
