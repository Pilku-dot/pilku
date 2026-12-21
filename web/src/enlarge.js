// Runs the agreed model in the background so the page stays responsive.
import { Image, OUT } from "./image.js";

let worker;

/** Handles one image at a time. `ms` counts the model's own running time only. */
export async function runModel(model, original) {
  worker ??= new Worker(new URL("./enlarge.worker.js", import.meta.url), { type: "module" });
  const { pixels, ms } = await new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data));
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      reject(new Error("Your browser couldn’t start the enlargement. Reload the page to try again."));
    };
    worker.postMessage({ model, pixels: original.pixels });
  });
  return { image: new Image(pixels, OUT), ms };
}
