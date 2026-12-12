import React, { useLayoutEffect, useRef, useState } from 'react';
import ShinyText from './reactbits/ShinyText';

// Label for a button or line that is working ("Issuing…"): the text shimmers instead of just changing.
// It reads the colour it sits on, so it works on a primary button and a plain one, in light and dark.
export const BusyLabel: React.FC<{ children: string }> = ({ children }) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [colors, setColors] = useState<{ base: string; shine: string } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    const [r, g, b] = getComputedStyle(el).color.match(/[\d.]+/g)!.map(Number);
    setColors({ base: `rgba(${r}, ${g}, ${b}, 0.55)`, shine: `rgb(${r}, ${g}, ${b})` });
  }, []);
  return (
    <span ref={ref}>
      {colors ? <ShinyText text={children} color={colors.base} shineColor={colors.shine} speed={1.6} shineWidth={50} /> : children}
    </span>
  );
};
