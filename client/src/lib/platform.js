/**
 * True only in the Android app's build (Chat-android's vite.config.js sets VITE_ANDROID).
 * Phones there have less room, so a few things move: Saved goes to the top of Chats and
 * Moments gets its own tab and screen. The web build leaves this false and drops that code.
 */
export const ANDROID = import.meta.env.VITE_ANDROID === "1";
