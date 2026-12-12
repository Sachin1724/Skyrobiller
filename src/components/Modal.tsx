import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import gsap from 'gsap';
import { EASE_OUT, reducedMotion } from '../lib/motion';

// Native <dialog>: focus trap, Esc to close and an inert background come from the platform.
export const Modal: React.FC<{ title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }> = ({ title, onClose, wide, children }) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // Rises from its own centre, so it reads as opening in place; a transform left behind would break position: fixed children
    gsap.fromTo(dialog, { opacity: 0, y: reducedMotion() ? 0 : 8, scale: reducedMotion() ? 1 : 0.97 }, { opacity: 1, y: 0, scale: 1, duration: reducedMotion() ? 0.1 : 0.2, ease: EASE_OUT, clearProps: 'transform,opacity' });
  }, []);

  return (
    <dialog ref={ref} className={`sheet relative ${wide ? 'max-w-4xl' : ''}`} onClose={onClose} aria-labelledby="modal-title">
      <h2 id="modal-title" className="px-4 pt-4 pb-3 pr-14 text-base font-semibold tracking-tight">{title}</h2>
      <div className="px-4 pb-4">{children}</div>
      {/* Last in the DOM so the dialog's initial focus lands on the first field, not on Close */}
      <button type="button" className="btn btn-icon absolute top-3 right-3" onClick={onClose} aria-label="Close">
        <X className="h-4 w-4" aria-hidden />
      </button>
    </dialog>
  );
};
