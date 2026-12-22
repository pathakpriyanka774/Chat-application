import { create } from "zustand";
import { persist } from "zustand/middleware";

/** Layout + preferences. Only preferences are persisted. */
export const useUI = create(
  persist(
    (set) => ({
      theme: "system", // light | dark | system
      // chatSound: a quieter tick for messages in the chat you have open (missing = on).
      notify: { toasts: true, sound: true, chatSound: true, desktop: false },
      enterToSend: true,
      infoOpen: true, // right panel preference on wide screens

      section: "chats", // chats | notifications | contacts | groups | calls | moments | saved | settings | profile
      filter: "all", // all | unread | groups
      side: "public", // public | org: which side of a public account in an organization is shown (see lib/access.js)
      panel: null, // null | info | search | thread | pad
      padId: null, // open notepad (null = the list of notepads)
      padFull: false, // notepad covers the conversation
      threadRootId: null,
      lightbox: null, // { items: [{url,name}], index }

      setTheme: (theme) => set({ theme }),
      setNotify: (patch) => set((s) => ({ notify: { ...s.notify, ...patch } })),
      setEnterToSend: (enterToSend) => set({ enterToSend }),
      /** On medium screens a notepad takes the sidebar's place, so picking a section closes it. */
      prevSection: "chats", // where Back leads from the profile: Settings, Chats (its ⋮ menu) or Notifications
      setSection: (section) =>
        set((s) => ({
          section,
          prevSection: s.section === section ? s.prevSection : s.section,
          ...(s.panel === "pad" && window.innerWidth < 1360 && { panel: null, padFull: false }),
        })),
      /** Back from the profile: to wherever it was opened from. */
      leaveProfile: () => set((s) => ({ section: s.prevSection && s.prevSection !== "profile" ? s.prevSection : "settings", prevSection: "chats" })),
      setFilter: (filter) => set({ filter }),
      /** Signing in or out: the next person starts on their chats, with nothing open. */
      resetView: () =>
        set({ section: "chats", prevSection: "chats", filter: "all", panel: null, padId: null, padFull: false, threadRootId: null, lightbox: null }),
      setSide: (side) => set({ side }),
      /** "info" or "search" — also remembers that the user likes the panel open. */
      openPanel: (panel) => set({ panel, infoOpen: true }),
      closePanel: () => set({ panel: null, threadRootId: null, infoOpen: false }),
      togglePanel: (panel) => set((s) => (s.panel === panel ? { panel: null, infoOpen: false } : { panel, infoOpen: true })),
      openThread: (threadRootId) => set({ panel: "thread", threadRootId }),
      /** Leaving a thread returns to the info panel if the user keeps it open. */
      closeThread: () =>
        set((s) => ({ panel: s.infoOpen && window.innerWidth >= 1360 ? "info" : null, threadRootId: null })),
      openPad: (padId = null) => set((s) => ({ panel: "pad", padId, padFull: s.panel === "pad" && s.padFull && Boolean(padId), threadRootId: null })),
      setPadFull: (padFull) => set({ padFull }),
      closePad: () => set((s) => ({ panel: s.infoOpen && window.innerWidth >= 1360 ? "info" : null, padFull: false })),
      openLightbox: (items, index = 0) => set({ lightbox: { items, index } }),
      closeLightbox: () => set({ lightbox: null }),
    }),
    {
      name: "chitchat-ui",
      partialize: (s) => ({ theme: s.theme, notify: s.notify, enterToSend: s.enterToSend, infoOpen: s.infoOpen, side: s.side }),
    }
  )
);
