function isIOSWebKit(): boolean {
  const ua = navigator.userAgent;
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  );
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to legacy path */
    }
  }
  if (!document.body) return false;

  // The hidden textarea steals focus; remember where it was so dialogs opened
  // right after the copy still return focus to their real trigger (F5).
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const restoreFocus = (): void => {
    if (previousFocus?.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  };

  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('aria-hidden', 'true');
  ta.tabIndex = -1;
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.width = '1px';
  ta.style.height = '1px';
  ta.style.padding = '0';
  ta.style.border = '0';
  ta.style.outline = 'none';
  ta.style.boxShadow = 'none';
  ta.style.background = 'transparent';
  ta.style.opacity = '0';
  ta.style.fontSize = '16px';
  ta.style.pointerEvents = 'none';

  document.body.append(ta);
  try {
    if (isIOSWebKit()) {
      // iOS WebKit refuses to populate a copyable selection on a readOnly
      // textarea via select(); toggle contentEditable + Range + setSelectionRange.
      ta.contentEditable = 'true';
      ta.readOnly = false;
      ta.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(ta);
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      ta.setSelectionRange(0, text.length);
    } else {
      ta.readOnly = true;
      ta.focus({ preventScroll: true });
      ta.select();
    }
    // Intentional legacy fallback: execCommand is deprecated but still works in
    // WebViews (older Android/iOS in-app browsers) where the Clipboard API is
    // unavailable or blocked — see commit cd5c7cb. Do not remove without
    // verifying the "clipboard denied" recovery flow still works.
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    ta.readOnly = true;
    ta.remove();
    restoreFocus();
  }
}
