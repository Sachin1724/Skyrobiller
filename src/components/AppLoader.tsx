import React, { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import logo from '../assets/logo.png';
import { leave, reducedMotion } from '../lib/motion';
import ShinyText from './reactbits/ShinyText';
import { Swirling } from './loading-ui/swirling';

// A design token as a colour string ShinyText can parse: read at render, so it follows light and dark
const token = (name: string) => `rgb(${getComputedStyle(document.documentElement).getPropertyValue(name).trim()})`;

// Shown while the profile and preferences load, so the app never flashes unstyled or half-empty.
// The logo and name, a swirling accent stroke that shows work is happening, and a shimmering status line.
// Stays at least a moment so it reads as a start-up, then fades.
export const AppLoader: React.FC<{ ready: boolean }> = ({ ready }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [minElapsed, setMinElapsed] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => { const t = setTimeout(() => setMinElapsed(true), 900); return () => clearTimeout(t); }, []);

  useEffect(() => {
    if (!(ready && minElapsed && ref.current)) return;
    // The logo lifts a touch as the whole screen fades, so the app seems to come forward out of it
    if (!reducedMotion()) gsap.to(ref.current.querySelector('[data-loader-mark]'), { scale: 1.08, duration: 0.26, ease: 'power2.out' });
    leave(ref.current, () => setGone(true));
  }, [ready, minElapsed]);

  if (gone) return null;
  return (
    <div ref={ref} role="status" aria-label="Starting Skyro Biller" className="fixed inset-0 z-[100] grid place-items-center bg-bg">
      <div className="flex flex-col items-center gap-4">
        <img data-loader-mark src={logo} alt="" width={64} height={64} className="h-16 w-16 rounded-md object-contain" />
        <div className="text-base font-semibold tracking-tight">Skyro Biller</div>
        <Swirling aria-hidden className="h-14 w-14 text-accent" />
        <div className="text-xs">
          <ShinyText text="Opening your books…" color={token('--ink-3')} shineColor={token('--ink')} speed={1.8} shineWidth={60} />
        </div>
      </div>
    </div>
  );
};
