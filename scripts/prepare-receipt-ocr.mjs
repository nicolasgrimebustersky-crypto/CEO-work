import { copyFile, mkdir } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const output = new URL("public/receipt-ocr/", root);
await mkdir(output, { recursive: true });
const files = {
  "worker.min.js": "tesseract.js/dist/worker.min.js",
  "worker.min.js.LICENSE.txt": "tesseract.js/dist/worker.min.js.LICENSE.txt",
  "tesseract-core-lstm.wasm.js": "tesseract.js-core/tesseract-core-lstm.wasm.js",
  "tesseract-core.LICENSE": "tesseract.js-core/LICENSE",
  "eng.traineddata.gz": "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
};
await Promise.all(Object.entries(files).map(([name, source]) =>
  copyFile(new URL(`node_modules/${source}`, root), new URL(name, output)),
));
