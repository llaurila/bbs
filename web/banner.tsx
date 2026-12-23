import { useEffect, useRef, useState } from "react";

export function Banner({
  name,
  revision = null,
  retryToken = 0,
}: {
  name: string;
  revision?: string | null;
  retryToken?: number;
}) {
  const [failed, setFailed] = useState(false);
  const lastRetry = useRef(retryToken);
  const src = revision
    ? `/api/branding/banner?revision=${encodeURIComponent(revision)}`
    : null;

  useEffect(() => {
    if (retryToken === lastRetry.current) return;
    lastRetry.current = retryToken;
    if (failed) setFailed(false);
  }, [retryToken, failed]);

  if (!src || failed)
    return (
      <div className="banner-fallback">
        <h2>{name}</h2>
      </div>
    );

  return (
    <div className="banner">
      <img
        src={src}
        alt=""
        aria-hidden="true"
        onError={() => setFailed(true)}
      />
    </div>
  );
}
