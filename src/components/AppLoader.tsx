import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import logo from '../assets/logo.png';
import { leave, reducedMotion } from '../lib/motion';
import ShinyText from './reactbits/ShinyText';

// A design token as a colour string ShinyText can parse: read at render, so it follows light and dark
const token = (name: string) => `rgb(${getComputedStyle(document.documentElement).getPropertyValue(name).trim()})`;

// Shown while the profile and preferences load, so the app never flashes unstyled or half-empty.
// An arc circles the logo while it works; the line under it shimmers. Stays at least a moment so it reads as a start-up, then fades.
export const AppLoader: React.FC<{ ready: boolean }> = ({ ready }) => {
  const ref = useRef<HTMLDivElement>(null);
  const arc = useRef<SVGGElement>(null);
  const [minElapsed, setMinElapsed] = useState(false);
  const [gone, setGone] = useState(false);

  useEffect(() => { const t = setTimeout(() => setMinElapsed(true), 900); return () => clearTimeout(t); }, []);

  // The arc turns forever until the loader leaves; with reduced motion it simply sits there
  useLayoutEffect(() => {
    if (!arc.current || reducedMotion()) return;
    const spin = gsap.to(arc.current, { rotation: 360, svgOrigin: '48 48', duration: 1.1, ease: 'none', repeat: -1 });
    return () => { spin.kill(); };
  }, [gone]);

  useEffect(() => {
    if (!(ready && minElapsed && ref.current)) return;
    // The logo lifts a touch as the whole screen fades, so the app seems to come forward out of it
    if (!reducedMotion()) gsap.to(ref.current.querySelector('[data-loader-mark]'), { scale: 1.08, duration: 0.26, ease: 'power2.out' });
    leave(ref.current, () => setGone(true));
  }, [ready, minElapsed]);

  if (gone) return null;
  return (
    <div ref={ref} role="status" aria-label="Starting Skyro Biller" className="fixed inset-0 z-[100] grid place-items-center bg-bg">
      <div className="flex flex-col items-center gap-5">
        <div data-loader-mark className="relative h-24 w-24">
          <svg viewBox="0 0 96 96" className="absolute inset-0" aria-hidden>
            <circle cx="48" cy="48" r="44" fill="none" strokeWidth="3" stroke="rgb(var(--ink) / 0.1)" />
            <g ref={arc}>
              <circle cx="48" cy="48" r="44" fill="none" strokeWidth="3" strokeLinecap="round" stroke="rgb(var(--accent))" strokeDasharray="70 207" />
            </g>
          </svg>
          <img src={logo} alt="" width={56} height={56} className="absolute left-1/2 top-1/2 h-14 w-14 -translate-x-1/2 -translate-y-1/2 rounded-md object-contain" />
        </div>
        <div className="text-center">
          <div className="text-base font-semibold tracking-tight">Skyro Biller</div>
          <div className="text-xs">
            <ShinyText text="Opening your books…" color={token('--ink-3')} shineColor={token('--ink')} speed={1.8} shineWidth={60} />
          </div>
        </div>
      </div>
    </div>
  );
};
