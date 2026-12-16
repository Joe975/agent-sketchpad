/**
 * Copy text to the clipboard. The tablet loads the app over plain HTTP, where
 * navigator.clipboard is missing, so fall back to a hidden textarea and execCommand.
 */
export async function copyText(text, doc = document) {
  if (doc.defaultView?.isSecureContext && doc.defaultView.navigator?.clipboard) {
    try {
      await doc.defaultView.navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall through */ }
  }
  const area = doc.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  doc.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = doc.execCommand('copy'); } catch { ok = false; }
  area.remove();
  return ok;
}
