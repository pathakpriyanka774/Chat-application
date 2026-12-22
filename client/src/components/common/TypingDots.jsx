/** Three dots rippling in turn: someone is typing. Decorative; the words beside it say so. */
export function TypingDots({ small = false }) {
  return (
    <span className={`typing-dots${small ? " is-small" : ""}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}
