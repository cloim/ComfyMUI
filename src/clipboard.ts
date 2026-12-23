// The Clipboard API exists only on HTTPS and localhost. On a plain HTTP address in the local
// network the text is copied through a temporary field instead.
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const previous = document.activeElement;
  // An open dialog keeps focus inside itself, so the field is placed there.
  const host =
    (previous instanceof HTMLElement && previous.closest('[role=dialog]')) || document.body;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  host.append(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (previous instanceof HTMLElement) previous.focus();
  if (!copied) throw new Error('클립보드에 복사하지 못했어요');
}
