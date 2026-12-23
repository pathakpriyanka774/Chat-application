/**
 * Touch screens: while the on-screen keyboard is up, <html data-keyboard> is set, so the
 * bottom tab bar can step aside instead of riding on top of the keyboard.
 *
 * The keyboard is "up" when something you type in has focus and the screen got shorter.
 * In the Android app the page itself shrinks (adjustResize); in mobile browsers it's the
 * visual viewport. A hardware keyboard shrinks nothing, so the bar stays.
 */
import { ANDROID } from "./platform";

const TYPING = "input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file], [type=range], [type=color]), textarea, [contenteditable]:not([contenteditable=false])";
const SHRUNK = 120; // px; less than any keyboard, more than a browser's address bar

export function watchKeyboard() {
  if (!matchMedia("(pointer: coarse)").matches) return;
  const root = document.documentElement;
  let full = window.innerHeight;
  let width = window.innerWidth;

  let settle = 0;
  const update = () => {
    const typing = document.activeElement?.matches?.(TYPING) ?? false;
    if (window.innerWidth !== width) {
      // Turned around: start over from this size.
      width = window.innerWidth;
      full = window.innerHeight;
    } else if (!typing) full = Math.max(full, window.innerHeight);
    const height = Math.min(window.innerHeight, window.visualViewport?.height ?? Infinity);
    const shrunk = height < full - SHRUNK;
    let open = typing && shrunk;
    // Android app: when typing stops the keyboard is still sliding away and the page grows only once it's gone.
    // Bringing the bar back before that puts it halfway up the screen for a moment, then it drops: wait for
    // the page to grow (or a second, if something else keeps it short).
    if (ANDROID && !open && shrunk && root.hasAttribute("data-keyboard")) {
      open = true;
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (document.activeElement?.matches?.(TYPING)) return update();
        full = Math.min(full, window.innerHeight + SHRUNK - 1); // whatever keeps it short isn't the keyboard
        update();
      }, 1000);
    }
    if (open !== root.hasAttribute("data-keyboard")) root.toggleAttribute("data-keyboard", open);
  };

  // Resize runs just before the frame is drawn, so the bar is gone in the same frame the page shrinks.
  window.addEventListener("resize", update);
  window.visualViewport?.addEventListener("resize", update);
  document.addEventListener("focusin", update);
  document.addEventListener("focusout", () => setTimeout(update)); // once focus has moved on
}
