/**
 * This phone's push notification address, when the Android app has one. Signing out
 * sends it along, so the server stops waking this phone for the account.
 */
let token = null;
export const setPushToken = (t) => (token = t || null);
export const pushToken = () => token;
