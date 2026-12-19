import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { messagePreview } from "../lib/preview";
import { openConversation, openMessage } from "../lib/e2ee";
import { connectSocket } from "../lib/socket";
import { playSound } from "../lib/sound";
import { useAuth } from "../store/auth";
import { conversationTitle, useChat } from "../store/chat";
import { useSaved } from "../store/saved";
import { toast } from "../store/toast";
import { useUI } from "../store/ui";

/** Wires socket events into the stores. Mount once, inside the authenticated app. */
export function useRealtime() {
  const navigate = useNavigate();
  const navRef = useRef(navigate);
  navRef.current = navigate;

  useEffect(() => {
    let socket = null;
    let cancelled = false;
    let retry;
    const chat = useChat.getState;
    let connectedBefore = false;
    // Decryption is async; a queue keeps messages in the order they arrived.
    let queue = Promise.resolve();
    const inOrder = (fn) => {
      queue = queue.then(fn).catch((err) => console.error("[realtime]", err));
    };

    async function notify(m) {
      // Someone started a chat with me: load it first so it can be named (and muted).
      if (!chat().conversations[m.conversation]) await chat().fetchConversation(m.conversation).catch(() => {});
      const conv = chat().conversations[m.conversation];
      if (!conv || conv.muted) return;
      const prefs = useUI.getState().notify;
      const visible = document.visibilityState === "visible" && document.hasFocus();
      if (chat().activeId === m.conversation && visible) {
        // Reading this chat right now: a quiet tick, no banner.
        if (prefs.sound && prefs.chatSound !== false) playSound("inChat");
        return;
      }
      const me = useAuth.getState().user?._id;
      const title = conv.type === "group" ? `${m.sender?.displayName} in ${conv.name}` : m.sender?.displayName;
      const body = messagePreview({ ...m, sender: { ...m.sender, _id: "other" } }, me);
      const played = prefs.sound ? await playSound("incoming") : false;
      const open = () => navRef.current(`/c/${m.conversation}`);
      if (document.visibilityState !== "visible" && prefs.desktop && "Notification" in window && Notification.permission === "granted") {
        // Our chime already played: keep the system notification silent so it doesn't ring twice.
        const n = new Notification(title, { body, icon: "/logo.svg", tag: m.conversation, renotify: true, silent: played });
        n.onclick = () => {
          window.focus();
          open();
          n.close();
        };
      } else if (prefs.toasts) {
        toast.message({ title: title || conversationTitle(conv), body, user: m.sender, onClick: open });
      }
    }

    const handlers = {
      connect: () => {
        if (connectedBefore) {
          chat().resync().catch(() => {});
          useSaved.getState().refresh();
        }
        connectedBefore = true;
      },
      connect_error: (err) => {
        if (err.message === "unauthorized") useAuth.getState().expire();
      },
      "message:new": (raw) =>
        inOrder(async () => {
          const m = await openMessage(raw);
          if (chat().receiveMessage(m)) notify(m).catch(() => {});
        }),
      "message:updated": (raw) => inOrder(async () => chat().updateMessage(await openMessage(raw))),
      "conversation:new": (raw) => inOrder(async () => chat().upsertConversation(await openConversation(raw))),
      "conversation:updated": (c) => chat().mergeShared(c),
      "conversation:removed": ({ conversationId, reason, by }) => {
        const conv = chat().conversations[conversationId];
        if (!conv) return; // already gone: this tab did it
        chat().removeConversation(conversationId);
        const me = useAuth.getState().user?._id;
        if (reason === "deleted" && by?._id !== me) {
          toast.info(conv.type === "group" ? `${by.displayName} deleted the group ${conv.name}` : `${by.displayName} deleted your chat`, "Its messages and files were removed for everyone.");
        } else if (reason === "removed") {
          toast.info(`You're no longer in ${conversationTitle(conv)}`);
        } // "hidden" / "left" / my own delete: done by me, maybe in another tab — nothing to announce
        if (location.pathname.endsWith(conversationId)) navRef.current("/");
      },
      receipt: (r) => chat().applyReceipt(r),
      "delivered:all": (r) => chat().applyDeliveredAll(r),
      typing: (t) => chat().setTyping(t),
      presence: (p) => chat().setPresence(p),
      "presence:init": ({ online }) => chat().initPresence(online),
      "saved:changed": (e) => useSaved.getState().applyRemote(e),
      "user:updated": (u) => chat().userUpdated(u),
    };
    const attach = (attempt = 0) =>
      connectSocket().then(
        (s) => {
          if (cancelled || !s) return;
          socket = s;
          for (const [event, fn] of Object.entries(handlers)) s.on(event, fn);
          if (s.connected) connectedBefore = true;
        },
        (err) => {
          if (cancelled) return;
          if (err?.status === 401) return useAuth.getState().expire();
          // Server unreachable or still waking up: try again with backoff.
          retry = setTimeout(() => attach(attempt + 1), Math.min(30_000, 2_000 * 2 ** attempt));
        }
      );
    attach();

    const prune = setInterval(() => chat().pruneTyping(), 2000);
    const onVisible = () => {
      const id = chat().activeId;
      if (id && document.visibilityState === "visible") chat().markRead(id);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);

    return () => {
      cancelled = true;
      clearTimeout(retry);
      if (socket) for (const [event, fn] of Object.entries(handlers)) socket.off(event, fn);
      clearInterval(prune);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, []);
}
