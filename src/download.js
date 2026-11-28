// Save text as a file on the device (exports). No network: a Blob URL clicked as a download.

// Some Android browsers start reading the blob only after click() returns, so revoking the URL
// at once can cancel the download (final review M5).
export const REVOKE_AFTER_MS = 10000;

/**
 * @param {string} filename @param {string} mime @param {string} text
 * @param {{document: Document, URL: typeof URL, Blob: typeof Blob, setTimeout: typeof setTimeout}} [env]
 */
export function download(filename, mime, text, env = globalThis) {
  const url = env.URL.createObjectURL(new env.Blob([text], { type: mime }));
  const a = env.document.createElement('a');
  a.href = url;
  a.download = filename;
  env.document.body.append(a);
  a.click();
  a.remove();
  env.setTimeout(() => env.URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
