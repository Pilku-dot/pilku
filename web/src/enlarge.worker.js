import url from "./provider.wasm?url";
import { provider } from "./provider.js";

let run;
self.onmessage = async ({ data }) => {
  try {
    run ??= await provider(await (await fetch(url)).arrayBuffer(), data.model);
    const pixels = run(data.pixels);
    self.postMessage({ pixels }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
