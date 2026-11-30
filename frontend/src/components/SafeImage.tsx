import { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

interface SafeImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  fallbackLabel?: string;
  videoControls?: boolean;
}

function isVideoAssetUrl(url?: string | null): boolean {
  if (!url) return false;
  const clean = url.split('?')[0].toLowerCase();
  return clean.endsWith('.mp4') || clean.endsWith('.webm');
}

export function SafeImage({
  src,
  alt,
  className = 'h-full w-full object-cover',
  fallbackLabel,
  videoControls = false,
}: SafeImageProps) {
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setErrored(false);
  }, [src]);

  if (!src || errored) {
    return (
      <div
        role="img"
        aria-label={alt}
        className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gradient-to-br from-[#161A23] to-[#0F1218] text-[#6B7280]"
      >
        <ImageIcon className="h-4 w-4 opacity-70" aria-hidden="true" />
        {fallbackLabel && (
          <span className="max-w-[90%] truncate text-[10px] font-medium">
            {fallbackLabel}
          </span>
        )}
      </div>
    );
  }

  if (isVideoAssetUrl(src)) {
    return (
      <video
        src={src}
        aria-label={alt}
        autoPlay
        loop
        muted={!videoControls}
        playsInline
        controls={videoControls}
        onError={() => setErrored(true)}
        className={className}
      />
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setErrored(true)}
      className={className}
    />
  );
}
