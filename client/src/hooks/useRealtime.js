import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { messagePreview } from "../lib/preview";
import { openConversation, openMessage, openMomentComment } from "../lib/e2ee";
import { connectSocket } from "../lib/socket";
import { playSound } from "../lib/sound";
import { useAuth } from "../store/auth";
import { callEvents, useCall } from "../store/call";
import { conversationTitle, useChat } from "../store/chat";
import { useMoments } from "../store/moments";
import { useNotifications } from "../store/notifications";
import { padTitle, usePads } from "../store/pads";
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

    /** Someone is showing me a notepad: put it beside the chat if I'm in it, else tell me. */
    function showPad(pad) {
      const ui = useUI.getState();
      const here = chat().activeId === pad.conversation;
      if (here && window.innerWidth >= 768 && ui.panel !== "pad") return ui.openPad(pad._id);
      if (here) return; // a banner in the chat offers it
      toast.message({
        title: `${pad.owner.displayName} is showing you a notepad`,
        body: padTitle(pad),
        user: pad.owner,
        duration: 8000,
        onClick: () => {
          useUI.getState().openPad(pad._id);
          navRef.current(`/c/${pad.conversation}`);
        },
      });
    }

    /** A banner for what nothing else announces (requests, removals and the like already have one). */
    function announce(n) {
      if (!useUI.getState().notify.toasts || useUI.getState().section === "notifications") return;
      const who = n.actor?.displayName || "Someone";
      const title = {
        "group.added": `${who} added you to ${n.conversation?.name}`,
        "group.admin": `${who} made you an admin of ${n.conversation?.name}`,
        "org.owner": `You now own ${n.organization?.name}`,
      }[n.type];
      if (!title) return;
      const open = () => {
        if (n.type === "org.owner") return useUI.getState().setSection("profile");
        useUI.getState().setSection("chats");
        navRef.current(`/c/${n.conversation._id}`);
      };
      toast.message({ title, body: n.type === "org.owner" ? "Join requests come to you now." : undefined, user: n.actor, onClick: open, duration: 8000 });
    }

    const handlers = {
      ...callEvents,
      connect: () => {
        if (connectedBefore) {
          useCall.getState().reconnected(); // a call in progress is picked up again first
          chat().resync().catch(() => {});
          useSaved.getState().refresh();
          useNotifications.getState().load().catch(() => {});
          useMoments.getState().load(useAuth.getState().user);
          usePads.getState().stale(); // anything may have changed while away: other chats load again when opened
          if (chat().activeId) usePads.getState().load(chat().activeId).catch(() => {});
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
      "pad:changed": ({ pad: dto }) =>
        inOrder(async () => {
          const pad = await usePads.getState().applyChanged(dto);
          if (pad) showPad(pad);
        }),
      "pad:removed": ({ padId, reason }) =>
        inOrder(async () => {
          const pad = usePads.getState().byId[padId];
          if (!pad) return;
          usePads.getState().drop(padId);
          const ui = useUI.getState();
          if (pad.owner._id === useAuth.getState().user?._id || ui.panel !== "pad" || ui.padId !== padId) return;
          ui.closePad();
          toast.info(reason === "deleted" ? `${pad.owner.displayName} deleted the notepad` : `${pad.owner.displayName} stopped showing the notepad`);
        }),
      "pad:ask": ({ padId, conversationId, user }) => {
        const pad = usePads.getState().byId[padId];
        usePads.getState().addAsk(padId, user._id);
        toast.message({
          title: `${user.displayName} wants to edit`,
          body: `${pad ? padTitle(pad) : "Your notepad"}. Click to allow.`,
          user,
          duration: 15_000,
          onClick: async () => {
            try {
              await usePads.getState().allowEdit(padId, conversationId, user._id);
              toast.success(`${user.displayName} can edit now`);
            } catch (err) {
              toast.error("Couldn't change sharing", err.message);
            }
          },
        });
      },
      "saved:changed": (e) => useSaved.getState().applyRemote(e),
      "notification:new": (n) => {
        useNotifications.getState().receive(n);
        announce(n);
      },
      "notification:updated": (n) => useNotifications.getState().update(n),
      "moment:new": (m) => useMoments.getState().receive(m),
      "moment:removed": ({ momentId }) => useMoments.getState().drop(momentId),
      "moment:seen": (e) => useMoments.getState().seenBy(e),
      "moment:comment": (e) => {
        const moments = useMoments.getState();
        moments.receiveComment(e);
        const v = moments.viewer;
        if (v?.panel === "comments" && v.startId === e.momentId) return; // already on screen
        const m = moments.byId[e.momentId];
        const me = useAuth.getState().user?._id;
        (m ? openMomentComment(m, e.comment).catch(() => null) : Promise.resolve(null)).then((text) =>
          toast.message({
            title: `${e.comment.user.displayName} commented on your moment`,
            body: text || undefined,
            user: e.comment.user,
            duration: 7000,
            onClick: () => useMoments.getState().open([me], me, e.momentId, "comments"),
          })
        );
      },
      "notification:removed": ({ _id }) => useNotifications.getState().removed(_id),
      "notifications:seen": () => useNotifications.getState().seenAll(),
      "notifications:changed": () => useNotifications.getState().load().catch(() => {}),
      "user:updated": (u) => chat().userUpdated(u),
      "account:updated": ({ user, removedFrom, joined, declinedBy, request }) => {
        useAuth.getState().accountUpdated(user);
        if (removedFrom) toast.info(`You're no longer in ${removedFrom}`, "You can't reach its people or groups any more.");
        if (declinedBy) toast.info(`${declinedBy} didn't accept your request`, "Ask them for the current invite code if you think that's a mistake.");
        if (joined) {
          if (!user.orgOnly) useUI.getState().setSide("org"); // open the organization they just got into
          toast.success(`You're in ${joined}`, user.orgOnly ? undefined : "Switch between Public and the organization at the top of your chats.");
        }
        if (request) {
          toast.message({
            title: `${request.user.displayName} wants to join ${request.organization}`,
            body: "Open to let them in or decline.",
            user: request.user,
            onClick: () => {
              useUI.getState().setSection("notifications");
              if (window.innerWidth < 768) navRef.current("/"); // on phones the list is under an open chat
            },
            duration: 8000,
          });
        }
      },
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
