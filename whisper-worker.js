// Speech to text on the phone. Only the model files are downloaded; no audio leaves.
import { env, pipeline } from './vendor/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages can't enable shared memory
env.backends.onnx.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;

const files = {};
const model = pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en', {
  revision: '794207fec2761281fe63a23a94b7e9f53a4efbc1', dtype: 'q8', device: 'wasm',
  progress_callback: (p) => {
    if (p.status !== 'progress' || !p.total) return;
    files[p.file] = p.loaded;
    postMessage({ type: 'progress', mb: Math.round(Object.values(files).reduce((a, b) => a + b, 0) / 1e6) });
  },
});
model.then(() => postMessage({ type: 'ready' }), (e) => postMessage({ type: 'failed', error: e.message || String(e) }));

self.onmessage = async ({ data }) => {
  try {
    const { text } = await (await model)(data, { max_new_tokens: 120 });
    postMessage({ type: 'text', text });
  } catch (e) {
    postMessage({ type: 'text', text: '', error: e.message || String(e) });
  }
};
