/**
 * The songs on this device, for music on moments. The web can't list them (a browser only
 * offers a file chooser), so this stays empty there; the Android app fills it in
 * (Chat-android/src/native/music.js) from the phone's music library.
 *
 *   list(): Promise<{ id, title, artist, duration, size }[]>, newest first. Throws an error with
 *           `denied: true` when the person said no to reading their music.
 *   open(song): Promise<File> — the song itself, to choose its part from.
 */
export const deviceMusic = {
  list: null,
  open: null,
};
