// Motion for the whole app, on GSAP, plus Lenis smooth scrolling for the content pane.
// One curve and short durations: a billing tool is used all day, so movement is small and quick,
// and removed entirely for people who ask for reduced motion.
import gsap from 'gsap';
import { CustomEase } from 'gsap/CustomEase';
import Lenis from 'lenis';

gsap.registerPlugin(CustomEase);

// Strong ease-out: starts fast, settles gently (the same curve the stylesheet uses)
export const EASE_OUT = CustomEase.create('skyro-out', '0.23, 1, 0.32, 1');
export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// A screen or panel arriving: fades in while rising a few pixels (or sliding in from the side).
// Children marked data-reveal then follow one after another.
export function enter(el: HTMLElement, { x = 0, y = 6 }: { x?: number; y?: number } = {}) {
  const reduce = reducedMotion();
  gsap.fromTo(el,
    { opacity: 0, x: reduce ? 0 : x, y: reduce ? 0 : y },
    // A leftover transform would become the containing block for position: fixed menus inside the screen
    { opacity: 1, x: 0, y: 0, duration: reduce ? 0.12 : 0.22, ease: EASE_OUT, clearProps: 'transform,opacity' });
  const parts = el.querySelectorAll<HTMLElement>('[data-reveal]');
  if (parts.length && !reduce) {
    gsap.fromTo(parts, { opacity: 0, y: 10 }, { opacity: 1, y: 0, stagger: 0.045, delay: 0.06, duration: 0.32, ease: EASE_OUT, clearProps: 'transform,opacity' });
  }
}

// Fades an element out, then calls done (used by the start-up loader)
export function leave(el: HTMLElement, done: () => void) {
  gsap.to(el, { opacity: 0, duration: reducedMotion() ? 0.08 : 0.26, ease: 'none', onComplete: done });
}

// Slides an indicator (the active-screen pill) to a new vertical position. A second call mid-flight retargets from where it is.
export function slideTo(el: HTMLElement, top: number, instant = false) {
  gsap.to(el, { y: top, duration: instant || reducedMotion() ? 0 : 0.26, ease: EASE_OUT, overwrite: 'auto' });
}

// Smooth wheel scrolling for the content pane, driven by GSAP's ticker so it shares one frame loop with the animations.
// Off for reduced motion. Nested scrollers opt out with data-lenis-prevent. Returns a cleanup.
export function smoothScroll(wrapper: HTMLElement, content: HTMLElement): { scrollToTop: () => void; destroy: () => void } {
  if (reducedMotion()) return { scrollToTop: () => { wrapper.scrollTop = 0; }, destroy: () => undefined };
  const lenis = new Lenis({ wrapper, content, duration: 0.7, easing: (t) => 1 - Math.pow(1 - t, 4), smoothWheel: true, autoRaf: false });
  const tick = (time: number) => lenis.raf(time * 1000);
  gsap.ticker.add(tick);
  gsap.ticker.lagSmoothing(0);
  return {
    scrollToTop: () => lenis.scrollTo(0, { immediate: true }),
    destroy: () => { gsap.ticker.remove(tick); lenis.destroy(); },
  };
}
