import { Building2, Clock, LoaderCircle, LogOut } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { JoinForm } from "./JoinForm";

/**
 * An account made for an organization, before its admin lets it in (or after they didn't).
 * It sees no one and no one sees it until then.
 */
export function WaitingRoom() {
  const user = useAuth((s) => s.user);
  const [joining, setJoining] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = user.pending;

  async function goPublic() {
    setBusy(true);
    try {
      await useAuth.getState().cancelJoinRequest();
      toast.success("Your account is public now", "You can ask to join an organization again in your profile.");
    } catch (err) {
      toast.error("That didn't work", err.message);
      setBusy(false);
    }
  }

  return (
    <main className="waiting topo">
      <section className="waiting-card" aria-live="polite">
        <span className="waiting-icon">{pending ? <Clock size={26} /> : <Building2 size={26} />}</span>
        {pending ? (
          <>
            <h1>Waiting for {pending.name} to let you in</h1>
            <p>
              Your request went to {pending.name}'s admin. As soon as they approve it, ChitChat opens with its people, chats and groups. You can keep this
              page open, or come back later.
            </p>
          </>
        ) : (
          <>
            <h1>You're not in an organization yet</h1>
            <p>Your request wasn't accepted. Ask the organization for its current invite code and try again, or use ChitChat on your own.</p>
          </>
        )}
        <div className="waiting-actions">
          <button className="btn btn-primary" onClick={() => setJoining(true)}>
            {pending ? "Use a different code" : "Enter an invite code"}
          </button>
          <button className="btn btn-soft" onClick={goPublic} disabled={busy}>
            {busy && <LoaderCircle size={16} className="spinner" />} Use ChitChat without an organization
          </button>
        </div>
        <button className="btn btn-ghost btn-sm waiting-logout" onClick={() => useAuth.getState().logout()}>
          <LogOut size={15} /> Log out
        </button>
      </section>
      {joining && <JoinForm kind="join" onClose={() => setJoining(false)} />}
    </main>
  );
}
