import { parseReceiptText, type ReceiptSuggestions } from "@/lib/receiptScan";

/** All OCR code and language data are served by the CRM. The file stays in the worker. */
export async function scanReceiptOnDevice(file: File, signal: AbortSignal): Promise<ReceiptSuggestions> {
  const { createWorker, OEM } = await import("tesseract.js");
  signal.throwIfAborted();
  const assets = new URL("/receipt-ocr/", window.location.href);
  let stop: (() => void) | undefined;
  let finished = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const cancel = new AbortController();
  const abort = () => cancel.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const interrupted = new Promise<never>((_, reject) => {
    cancel.signal.addEventListener("abort", () => reject(cancel.signal.reason), { once: true });
    timeout = setTimeout(() => cancel.abort(new Error("Receipt scan timed out.")), 25_000);
  });
  const read = async () => {
    const worker = await createWorker("eng", OEM.LSTM_ONLY, {
      workerPath: new URL("worker.min.js", assets).href,
      corePath: new URL("tesseract-core-lstm.wasm.js", assets).href,
      langPath: assets.href,
      workerBlobURL: false,
      legacyCore: false,
      legacyLang: false,
      errorHandler: () => cancel.abort(new Error("Receipt scanning is unavailable.")),
    });
    stop = () => { void worker.terminate(); };
    // Initialization may finish after timeout or after the assistant was closed.
    if (finished) { stop(); return {}; }
    const { data } = await worker.recognize(file);
    return data.confidence >= 55 ? parseReceiptText(data.text) : {};
  };
  try {
    return await Promise.race([read(), interrupted]);
  } finally {
    finished = true;
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
    stop?.();
  }
}
