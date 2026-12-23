import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import { useNavigate, useParams } from "react-router";
import { CallScreen } from "../components/call/CallScreen";
import { Lightbox } from "../components/common/Lightbox";
import { MomentComposer } from "../components/moments/MomentComposer";
import { MomentViewer } from "../components/moments/MomentViewer";
import { MomentsPanel } from "../components/moments/MomentsPanel";
import { ANDROID } from "../lib/platform";
import { NavRail } from "../components/NavRail";
import { SideSwitch } from "../components/org/SideSwitch";
import { WaitingRoom } from "../components/org/WaitingRoom";
import { Conversation } from "../components/chat/Conversation";
import { EmptyChat } from "../components/chat/EmptyChat";
import { InfoPanel } from "../components/panel/InfoPanel";
import { ThreadPanel } from "../components/panel/ThreadPanel";
import { CallsPanel } from "../components/sidebar/CallsPanel";
import { ChatList } from "../components/sidebar/ChatList";
import { ContactsPanel } from "../components/sidebar/ContactsPanel";
import { NotificationsPanel } from "../components/sidebar/NotificationsPanel";
import { ProfilePanel } from "../components/sidebar/ProfilePanel";
import { SavedPanel } from "../components/saved/SavedPanel";
import { SettingsPanel } from "../components/sidebar/SettingsPanel";
import { MOBILE, useMediaQuery, WIDE } from "../hooks/useMediaQuery";
import { useRealtime } from "../hooks/useRealtime";
import { hasBothSides, isWaiting, sideOfConv } from "../lib/access";
import { useAuth } from "../store/auth";
import { useChat, wasRemoved } from "../store/chat";
import { useMoments } from "../store/moments";
import { useNotifications } from "../store/notifications";
import { usePads } from "../store/pads";
import { toast } from "../store/toast";
import { useUI } from "../store/ui";
import "../styles/app.css";
import "../styles/chat.css";
import "../styles/panel.css";
import "../styles/saved.css";
import "../styles/moments.css";
import "../styles/pad.css";

/** Sections that differ between the public side and the organization. */
const SWITCHED = new Set(["chats", "groups", "contacts", "moments"]);

const PadPanel = lazy(() => import("../components/pad/PadPanel"));

const SECTIONS = {
  chats: () => <ChatList />,
  notifications: () => <NotificationsPanel />,
  groups: () => <ChatList groupsOnly />,
  contacts: () => <ContactsPanel />,
  calls: () => <CallsPanel />,
  ...(ANDROID && { moments: () => <MomentsPanel /> }), // the Android app's Moments tab
  saved: () => <SavedPanel />,
  settings: () => <SettingsPanel />,
  profile: () => <ProfilePanel />,
};

export default function ChatApp() {
  useRealtime();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const loaded = useChat((s) => s.loaded);
  const exists = useChat((s) => Boolean(conversationId && s.conversations[conversationId]));
  const section = useUI((s) => s.section);
  const panel = useUI((s) => s.panel);
  const threadRootId = useUI((s) => s.threadRootId);
  const padFull = useUI((s) => s.padFull);
  const wide = useMediaQuery(WIDE);
  const covered = useMediaQuery(MOBILE) && Boolean(conversationId); // on phones the chat lies over the list
  const user = useAuth((s) => s.user);
  const waiting = isWaiting(user);
  const both = hasBothSides(user);
  const orgId = user?.organization?._id;

  // Let in (or out) meanwhile: the chats change with it.
  useEffect(() => {
    if (waiting) return;
    useChat
      .getState()
      .loadConversations()
      .then(() => useChat.getState().preloadRecent())
      .catch((err) => toast.error("Couldn't load your chats", err.message));
    useNotifications.getState().load().catch(() => {});
    useMoments.getState().load(useAuth.getState().user);
  }, [waiting, orgId]);

  // A chat opened from the other side (a notification, a link) brings its side along.
  const convSide = useChat((s) => (conversationId && s.conversations[conversationId] ? sideOfConv(s.conversations[conversationId], user) : null));
  useLayoutEffect(() => {
    if (both && convSide && useUI.getState().side !== convSide) useUI.getState().setSide(convSide);
  }, [both, convSide]);

  // Before painting, so a chat appears complete (unread line, panels) in one step.
  useLayoutEffect(() => {
    if (!loaded) return;
    const chat = useChat.getState();
    if (conversationId && !exists) {
      if (wasRemoved(conversationId)) return void navigate("/", { replace: true });
      chat.fetchConversation(conversationId).catch(() => {
        toast.error("That conversation isn't available");
        navigate("/", { replace: true });
      });
      return;
    }
    chat.openConversation(conversationId ?? null);
    const ui = useUI.getState();
    if (!conversationId) useUI.setState({ panel: null, threadRootId: null });
    else if (ui.panel === "pad" && usePads.getState().byId[ui.padId]?.conversation === conversationId) return;
    else if (ui.panel === "pad" || ui.panel === "thread" || ui.panel === "search") useUI.setState({ panel: wide && ui.infoOpen ? "info" : null, threadRootId: null });
    else if (wide && ui.infoOpen && !ui.panel) useUI.setState({ panel: "info" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, loaded, exists]);

  const showPanel = Boolean(panel && conversationId && exists);

  if (waiting) return <WaitingRoom />;

  return (
    <div className="shell topo" data-view={conversationId ? "chat" : "list"} data-panel={showPanel ? panel : "none"} data-full={padFull}>
      <NavRail inert={covered} />
      <section className="pane list-pane" aria-label="Sidebar" inert={covered}>
        {both && SWITCHED.has(section) && <SideSwitch />}
        {ANDROID ? (
          // The phone app keeps Chats built while another section shows: going back to it is instant and still.
          <>
            {section !== "chats" && SECTIONS[section]?.()}
            <ChatList hidden={section !== "chats" && section in SECTIONS} />
          </>
        ) : (
          (SECTIONS[section]?.() ?? <ChatList />)
        )}
      </section>
      <main className="pane chat-pane">
        {conversationId && exists ? <Conversation key={conversationId} id={conversationId} /> : <EmptyChat loading={!loaded} />}
      </main>
      {showPanel && (
        <>
          {!wide && panel !== "pad" && <div className="scrim" onClick={() => (panel === "thread" ? useUI.getState().closeThread() : useUI.getState().closePanel())} />}
          <aside className="pane side-pane" aria-label={{ thread: "Thread", pad: "Notepad" }[panel] || "Conversation details"}>
            {panel === "pad" ? (
              <Suspense fallback={null}>
                <PadPanel key={conversationId} conversationId={conversationId} />
              </Suspense>
            ) : panel === "thread" ? (
              <ThreadPanel key={threadRootId} conversationId={conversationId} rootId={threadRootId} />
            ) : (
              <InfoPanel key={conversationId} conversationId={conversationId} />
            )}
          </aside>
        </>
      )}
      <Lightbox />
      <MomentViewer />
      <MomentComposer />
      <CallScreen />
    </div>
  );
}
