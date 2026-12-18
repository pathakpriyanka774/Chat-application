import { useEffect, useState } from "react";
import { cachedFileUrl, fileUrl } from "../lib/e2ee";

/** Displayable URL for an attachment; encrypted files are fetched and decrypted in memory. */
export function useFileUrl(a, { enabled = true } = {}) {
  const [state, setState] = useState(() => ({ url: cachedFileUrl(a), error: null }));
  useEffect(() => {
    const cached = cachedFileUrl(a);
    if (cached || !a?.url || !enabled) {
      setState({ url: cached, error: null });
      return;
    }
    let live = true;
    fileUrl(a).then(
      (url) => live && setState({ url, error: null }),
      (error) => live && setState({ url: null, error })
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a?.url, a?.key, enabled]);
  return state;
}
