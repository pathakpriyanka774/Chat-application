import { Check, CheckCheck, CircleAlert, Clock } from "lucide-react";

const LABEL = { sending: "Sending", sent: "Sent", delivered: "Delivered", seen: "Seen", failed: "Not sent" };

export function Receipt({ status, size = 15 }) {
  const Icon = status === "sending" ? Clock : status === "sent" ? Check : status === "failed" ? CircleAlert : CheckCheck;
  return (
    <span className={`receipt is-${status}`} title={LABEL[status]} aria-label={LABEL[status]}>
      <Icon size={status === "sending" ? size - 3 : size} strokeWidth={2.2} />
    </span>
  );
}
