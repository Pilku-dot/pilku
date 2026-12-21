import url from "./provider.wasm?url";
import { provider } from "./provider.js";

let run;
self.onmessage = async ({ data }) => {
  try {
    run ??= await provider(await (await fetch(url)).arrayBuffer(), data.model);
    const start = performance.now();
    const pixels = run(data.pixels);
    const ms = performance.now() - start;
    self.postMessage({ pixels, ms }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
