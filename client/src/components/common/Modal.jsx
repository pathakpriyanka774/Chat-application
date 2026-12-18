import { X } from "lucide-react";
import { useEffect, useRef } from "react";

/** Native <dialog>: focus trap, Escape and backdrop come for free. */
export function Modal({ title, onClose, children, footer, width }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    return () => d.open && d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={title}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={19} />
        </button>
      </div>
      {children}
      {footer && <div className="modal-foot">{footer}</div>}
    </dialog>
  );
}
