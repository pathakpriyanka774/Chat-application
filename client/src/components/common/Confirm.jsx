import { useState } from "react";
import { Modal } from "./Modal";

/** Small confirmation dialog for destructive actions. */
export function Confirm({ title, body, confirmLabel, onConfirm, onClose, danger = true }) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn btn-soft" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
                onClose();
              } catch {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <p style={{ color: "var(--text-2)" }}>{body}</p>
      </div>
    </Modal>
  );
}
