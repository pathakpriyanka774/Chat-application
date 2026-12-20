import { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Toasts } from "./components/common/Toasts";
import { setUnauthorizedHandler } from "./lib/api";
import { useAuth } from "./store/auth";
import { useChat } from "./store/chat";
import { usePads } from "./store/pads";
import { useSaved } from "./store/saved";
import { useUI } from "./store/ui";

const AuthPage = lazy(() => import("./pages/AuthPage"));
const ChatApp = lazy(() => import("./pages/ChatApp"));
const UnlockPage = lazy(() => import("./pages/UnlockPage"));

function useThemeSync() {
  const theme = useUI((s) => s.theme);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.theme = theme === "system" ? (mq.matches ? "dark" : "light") : theme;
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme]);
}

function Splash() {
  const waking = useAuth((s) => s.waking);
  return (
    <div className="splash" aria-busy="true" aria-label="Loading ChitChat">
      <div className="splash-inner">
        <img src="/logo.svg" alt="" width="56" height="56" />
        {waking && (
          <p className="splash-note" role="status">
            Starting the server. This can take up to a minute after a quiet spell.
          </p>
        )}
      </div>
    </div>
  );
}

export default function App() {
  const status = useAuth((s) => s.status);
  useThemeSync();

  useEffect(() => {
    setUnauthorizedHandler(() => useAuth.getState().expire());
    useAuth.getState().bootstrap();
  }, []);

  useEffect(() => {
    if (status !== "guest") return;
    useChat.getState().reset();
    useSaved.getState().reset();
    usePads.getState().reset();
  }, [status]);

  if (status === "loading") return <Splash />;
  if (status === "locked") {
    return (
      <Suspense fallback={<Splash />}>
        <UnlockPage />
        <Toasts />
      </Suspense>
    );
  }
  const authed = status === "authed";
  const app = authed ? <ChatApp /> : <Navigate to="/login" replace />;

  return (
    <BrowserRouter>
      <Suspense fallback={<Splash />}>
        <Routes>
          {/* The keys give each page its own form: nothing typed or reported on one shows up on the other. */}
          <Route path="/login" element={authed ? <Navigate to="/" replace /> : <AuthPage key="login" mode="login" />} />
          <Route path="/register" element={authed ? <Navigate to="/" replace /> : <AuthPage key="register" mode="register" />} />
          <Route path="/" element={app} />
          <Route path="/c/:conversationId" element={app} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <Toasts />
    </BrowserRouter>
  );
}
