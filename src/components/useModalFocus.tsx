import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'details > summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    let cur: HTMLElement | null = el;
    while (cur) {
      const style = window.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      cur = cur.parentElement;
    }
  }
  return true;
}

export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(isElementVisible);
}

export interface UseModalFocusOptions {
  isOpen?: boolean;
  containerRef: { current: HTMLElement | null };
  initialFocusRef?: { current: HTMLElement | null };
  onClose: () => void;
}

/**
 * Manages modal accessibility: sets initial focus inside the dialog, traps Tab
 * navigation within it, handles Escape to close, and restores opener focus.
 */
export function useModalFocus({ isOpen = true, containerRef, initialFocusRef, onClose }: UseModalFocusOptions) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;

    const previousActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = containerRef.current;

    const initialTarget = initialFocusRef?.current ?? getFocusableElements(container)[0] ?? container;
    initialTarget?.focus?.();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;
      const scope = containerRef.current;
      if (!scope) return;

      const focusables = getFocusableElements(scope);
      if (focusables.length === 0) {
        event.preventDefault();
        scope.focus?.();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (event.shiftKey) {
        if (!active || active === first || !scope.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !scope.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (previousActive && previousActive.isConnected && typeof previousActive.focus === 'function') {
        previousActive.focus();
      }
    };
  }, [isOpen, containerRef, initialFocusRef]);
}
