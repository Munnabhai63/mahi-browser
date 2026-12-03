/**
 * Opens an external HTTP/HTTPS/mailto URL via Electron's validated IPC shell
 * handler when available, falling back to browser window.open in web mode.
 */
export async function openExternalSafe(url: string): Promise<boolean> {
  try {
    if (typeof window !== 'undefined' && window.mahiAPI?.openExternalUrl) {
      const res = await window.mahiAPI.openExternalUrl(url);
      return Boolean(res?.success ?? true);
    }
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
