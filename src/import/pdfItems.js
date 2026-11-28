// Opens a statement PDF with pdf.js on the device and returns every text item with its
// position. Nothing here touches the network: the file arrives as an ArrayBuffer and pdf.js is
// loaded from the vendored copy. A password, if one is needed, lives only in local variables
// for the duration of the call: it is never stored, logged or put into an error.

/** @typedef {import('./types.js').Item} Item */
/** @typedef {typeof import('../../vendor/pdfjs/6.5.438/pdf.min.mjs')} PdfJsModule */

export const PDFJS_VERSION = '6.5.438';
const VENDOR = `../../vendor/pdfjs/${PDFJS_VERSION}/`;
const MAX_PASSWORD_TRIES = 3;

export class PdfPasswordError extends Error {
  /** @param {'cancelled' | 'incorrect'} reason */
  constructor(reason) {
    super(reason === 'cancelled' ? 'PDF password entry was cancelled' : 'Incorrect PDF password');
    this.name = 'PdfPasswordError';
    this.reason = reason;
  }
}

let vendored;
/** Lazily load the vendored browser build of pdf.js (main module and worker). */
function loadVendoredPdfJs() {
  vendored ??= import(new URL(`${VENDOR}pdf.min.mjs`, import.meta.url).href).then((mod) => {
    mod.GlobalWorkerOptions.workerSrc = new URL(`${VENDOR}pdf.worker.min.mjs`, import.meta.url).href;
    return mod;
  });
  return vendored;
}

/**
 * @param {ArrayBuffer | Uint8Array} data the PDF file (left untouched: pdf.js gets a copy)
 * @param {() => Promise<string | null>} getPassword asked only if the PDF is encrypted, at most
 *   3 times; return null to cancel
 * @param {PdfJsModule} [pdfjs] pdf.js module (Node tests pass the legacy build); defaults to the
 *   vendored browser build
 * @returns {Promise<Item[]>} items per page in content order, y growing down from the page top
 */
export async function extractItems(data, getPassword, pdfjs) {
  pdfjs ??= await loadVendoredPdfJs();
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  // One worker for every password attempt, so a retry doesn't start (and load) a new one.
  // The worker has its own log level; errors only (statements with non-embedded standard fonts
  // warn about font data, which text extraction doesn't need).
  const worker = new pdfjs.PDFWorker({ verbosity: pdfjs.VerbosityLevel.ERRORS });
  try {
    const task = await open(pdfjs, worker, bytes, getPassword);
    try {
      return await readItems(await task.promise);
    } finally {
      await task.destroy(); // frees the document
    }
  } finally {
    worker.destroy();
  }
}

/** Open the document, asking for the password (at most 3 times) if it is encrypted. */
async function open(pdfjs, worker, bytes, getPassword) {
  let password;
  for (let tries = 0; ; tries++) {
    const task = pdfjs.getDocument({
      data: bytes.slice(), // pdf.js transfers its input to the worker; keep the caller's intact
      password,
      worker,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
    });
    try {
      await task.promise;
      return task;
    } catch (err) {
      await task.destroy();
      if (err?.name !== 'PasswordException') throw err;
      if (tries >= MAX_PASSWORD_TRIES) throw new PdfPasswordError('incorrect');
      password = await getPassword();
      if (password == null) throw new PdfPasswordError('cancelled');
    }
  }
}

/** @returns {Promise<Item[]>} */
async function readItems(doc) {
  const items = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    for (const it of content.items) {
      const text = it.str?.trim();
      if (!text) continue;
      // The viewport flips PDF space (origin bottom-left, y up) to top-left with y down.
      const [x, y] = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
      // Width of the text run in the same units as x (pdf.js gives it in page units).
      const w = round(Math.abs(it.width ?? 0) * viewport.scale);
      items.push({ page: p, x: round(x), y: round(y), w, text });
    }
    page.cleanup();
  }
  return items;
}

const round = (n) => Math.round(n * 100) / 100;
