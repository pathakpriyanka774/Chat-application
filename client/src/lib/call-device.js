/**
 * What the device adds to a call. In a browser, nothing: the page does it all. The Android
 * app fills these in (Chat-android/src/native/calls.js): the phone's ringing screen, staying
 * alive in the background during a call, earpiece or speaker, the screen going dark at the ear.
 */
export const callDevice = {
  /** True when the device rings by itself (the Android app in the background): no tone from the page. */
  ringsItself: () => false,
  /** A call begins: mine going out, or one I answered. */
  started: (_call) => {},
  /** The two devices are connected. */
  connected: (_call) => {},
  /** Speaker changed (phones only). */
  route: (_speaker) => {},
  ended: () => {},
  /** Whether the speaker can be switched (only the phone app can). */
  canRoute: false,
  /**
   * Ringing over the lock screen, on phones that ask for it (Android 14 and later):
   * { allowed: () => Promise<boolean>, open: () => void }, or null.
   */
  lockScreen: null,
};
