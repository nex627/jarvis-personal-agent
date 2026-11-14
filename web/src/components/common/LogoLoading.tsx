import { tenantBrandName } from '@/config/tenant';
import { APP_BASE } from '../../utils/url';

interface LogoLoadingProps {
  /** Show full animated logo with wordmark */
  full?: boolean;
  /** Size of the icon-only variant (default 64) */
  size?: number;
  /** Optional label below the logo */
  label?: string;
}

/**
 * Animated loading screen with the Sanshi AI logo.
 * - `full` mode: shows the complete animated wordmark SVG via <object> so currentColor inherits from CSS
 * - default: shows the icon with a subtle pulse animation
 */
export function LogoLoading({ full, size = 64, label }: LogoLoadingProps) {
  if (full) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center gap-5">
        <img
          src={`${APP_BASE}icons/brand-mark.png`}
          alt={tenantBrandName()}
          className="w-[min(38vw,128px)] h-auto rounded-2xl animate-pulse"
        />
        <span className="text-[30px] font-black tracking-[0.02em] leading-none whitespace-nowrap bg-gradient-to-r from-[#D4A853] via-[#8B6EC8] to-[#4ECDC4] bg-clip-text text-transparent select-none">{tenantBrandName()}</span>
        {label && <p className="text-sm text-muted-foreground">{label}</p>}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4">
      <img
        src={`${APP_BASE}icons/icon-192.png`}
        alt={tenantBrandName()}
        className="animate-pulse rounded-2xl"
        style={{ width: size, height: size }}
      />
      {label && <p className="text-sm text-muted-foreground">{label}</p>}
    </div>
  );
}
