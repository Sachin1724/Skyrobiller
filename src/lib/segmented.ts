// Every .segmented tab bar gets one highlight pill that glides from the old tab to the new one.
// Done here, once, by watching aria-pressed, so no screen has to know about it.
import gsap from 'gsap';
import { reducedMotion, EASE_OUT } from './motion';

const pillOf = (bar: HTMLElement) => {
  let pill = bar.querySelector<HTMLElement>(':scope > .seg-pill');
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'seg-pill';
    pill.setAttribute('aria-hidden', 'true');
    bar.append(pill);
  }
  return pill;
};

function place(bar: HTMLElement, instant: boolean) {
  const on = bar.querySelector<HTMLElement>(':scope > button[aria-pressed="true"]');
  const pill = pillOf(bar);
  if (!on || !on.offsetWidth) { pill.style.opacity = '0'; return; }
  const first = pill.style.opacity !== '1';
  pill.style.opacity = '1';
  pill.style.top = `${on.offsetTop}px`;
  pill.style.height = `${on.offsetHeight}px`;
  if (instant || first || reducedMotion()) {
    gsap.set(pill, { width: on.offsetWidth, x: on.offsetLeft });
    return;
  }
  // Width is animated on purpose: the pill is tiny and absolutely positioned, so no layout is touched
  gsap.to(pill, { width: on.offsetWidth, x: on.offsetLeft, duration: 0.3, ease: EASE_OUT, overwrite: 'auto' });
}

export function initSegmented() {
  const sweep = (instant: boolean) => document.querySelectorAll<HTMLElement>('.segmented').forEach((bar) => place(bar, instant));
  new MutationObserver((records) => {
    const jumped = records.some((r) => r.type === 'childList'); // a bar appeared: no animation from nowhere
    requestAnimationFrame(() => sweep(jumped));
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed'] });
  window.addEventListener('resize', () => sweep(true));
}
