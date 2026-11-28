/*
 * Saving a file the app made (a strategy PDF, a backup). On a computer it downloads. On a phone, and above all in an
 * iPhone Home Screen app where downloads are unreliable, it goes through the share sheet (Save to Files, AirDrop,
 * Messages…). The share sheet needs a fresh tap, and a file can take seconds to make, so the share is offered as its own
 * button once the file is ready: `shareableFile` says whether to, `shareFile` opens the sheet from that tap.
 */

/** A phone or tablet whose browser can share files. */
export function prefersShareSheet() {
  return typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function" &&
    typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
}

/** The file to offer through the share sheet, or null when it should simply download. */
export function shareableFile(data: BlobPart, filename: string, type: string): File | null {
  if (!prefersShareSheet()) return null;
  const file = new File([data], filename, { type });
  try { return navigator.canShare({ files: [file] }) ? file : null; } catch { return null; }
}

/** Opens the share sheet for a file (call from a tap). False when the person closed it without choosing. */
export async function shareFile(file: File): Promise<boolean> {
  try { await navigator.share({ files: [file], title: file.name }); return true; }
  catch (reason) {
    if (reason instanceof DOMException && reason.name === "AbortError") return false;
    throw reason;
  }
}

/** Downloads a file (computers, and browsers that can't share files). */
export function downloadFile(data: BlobPart, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement("a");
  link.href = url; link.download = filename;
  document.body.append(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
