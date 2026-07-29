/**
 * Handing a file to the browser.
 *
 * An anchor with a `download` attribute rather than the File System Access API:
 * it works everywhere, needs no permission prompt, and puts the file where the
 * person already expects downloads to land.
 */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // Revoked on a later turn so the navigation has taken the URL first.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
