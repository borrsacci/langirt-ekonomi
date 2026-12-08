import { useEffect, useState } from 'react';

const NON_TEXT = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'file', 'color', 'image']);
const isTextField = (el: Element | null) =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NON_TEXT.has(el.type)) || (el instanceof HTMLElement && el.isContentEditable);

/**
 * Klavye açık mı? Telefonda bir yazı alanına odaklanınca klavye açılır ve ekran küçülür; o sırada alt menüyü
 * gizleriz ki ekranın yarısını kaplamasın. Odaklanan alanı da görünür ortaya kaydırırız.
 */
export function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onIn = (e: FocusEvent) => {
      if (!isTextField(e.target as Element)) return;
      setOpen(true);
      clearTimeout(t);
      // klavye açılıp ekran yeniden boyutlanınca alanı ortala
      t = setTimeout(() => (e.target as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
    };
    const onOut = () => {
      clearTimeout(t);
      // odak başka bir yazı alanına geçiyorsa kapatma
      setTimeout(() => setOpen(isTextField(document.activeElement)), 50);
    };
    document.addEventListener('focusin', onIn);
    document.addEventListener('focusout', onOut);
    return () => {
      clearTimeout(t);
      document.removeEventListener('focusin', onIn);
      document.removeEventListener('focusout', onOut);
    };
  }, []);
  return open;
}
