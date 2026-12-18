import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useToasts } from "../../store/toast";
import { UserAvatar } from "./Avatar";

const ICONS = { info: Info, success: CircleCheck, error: CircleAlert };

export function Toasts() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const Icon = ICONS[t.type];
        const content = (
          <>
            {t.user ? <UserAvatar user={t.user} size={34} /> : Icon && <Icon size={19} />}
            <span className="toast-text">
              <strong>{t.title}</strong>
              {t.body && <span>{t.body}</span>}
            </span>
          </>
        );
        return t.onClick ? (
          <button
            key={t.id}
            className={`toast is-${t.type}`}
            onClick={() => {
              t.onClick();
              dismiss(t.id);
            }}
          >
            {content}
          </button>
        ) : (
          <div key={t.id} className={`toast is-${t.type}`}>
            {content}
            <button className="icon-btn sm" style={{ color: "inherit" }} onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={16} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
