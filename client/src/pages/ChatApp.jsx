import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import { useNavigate, useParams } from "react-router";
import { Lightbox } from "../components/common/Lightbox";
import { NavRail } from "../components/NavRail";
import { Conversation } from "../components/chat/Conversation";
import { EmptyChat } from "../components/chat/EmptyChat";
import { InfoPanel } from "../components/panel/InfoPanel";
import { ThreadPanel } from "../components/panel/ThreadPanel";
import { CallsPanel } from "../components/sidebar/CallsPanel";
import { ChatList } from "../components/sidebar/ChatList";
import { ContactsPanel } from "../components/sidebar/ContactsPanel";
import { ProfilePanel } from "../components/sidebar/ProfilePanel";
import { SavedPanel } from "../components/saved/SavedPanel";
import { SettingsPanel } from "../components/sidebar/SettingsPanel";
import { MOBILE, useMediaQuery, WIDE } from "../hooks/useMediaQuery";
import { useRealtime } from "../hooks/useRealtime";
import { useChat, wasRemoved } from "../store/chat";
import { usePads } from "../store/pads";
import { toast } from "../store/toast";
import { useUI } from "../store/ui";
import "../styles/app.css";
import "../styles/chat.css";
import "../styles/panel.css";
import "../styles/saved.css";
import "../styles/pad.css";

const PadPanel = lazy(() => import("../components/pad/PadPanel"));

const SECTIONS = {
  chats: () => <ChatList />,
  groups: () => <ChatList groupsOnly />,
  contacts: () => <ContactsPanel />,
  calls: () => <CallsPanel />,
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

  useEffect(() => {
    useChat
      .getState()
      .loadConversations()
      .then(() => useChat.getState().preloadRecent())
      .catch((err) => toast.error("Couldn't load your chats", err.message));
  }, []);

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

  return (
    <div className="shell topo" data-view={conversationId ? "chat" : "list"} data-panel={showPanel ? panel : "none"} data-full={padFull}>
      <NavRail inert={covered} />
      <section className="pane list-pane" aria-label="Sidebar" inert={covered}>
        {SECTIONS[section]?.() ?? <ChatList />}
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
    </div>
  );
}
