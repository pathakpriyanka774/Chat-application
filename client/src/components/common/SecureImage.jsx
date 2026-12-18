import { ImageOff } from "lucide-react";
import { useFileUrl } from "../../hooks/useFileUrl";

/** <img> for an attachment. Encrypted images are decrypted in the browser first. */
export function SecureImage({ a, alt = "", ...props }) {
  const { url, error } = useFileUrl(a);
  if (error) {
    return (
      <span className="img-missing" role="img" aria-label="Image unavailable">
        <ImageOff size={20} />
      </span>
    );
  }
  return url ? <img src={url} alt={alt} {...props} /> : <span className="img-loading skeleton" aria-hidden="true" />;
}
