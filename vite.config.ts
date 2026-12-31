import { rmSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * Keeps local `public/models/*.onnx` (215 MB) available during `vite dev`,
 * while excluding >25 MiB binary model weights from static `dist/` so
 * Cloudflare Pages deploys cleanly and serves models via `/api/model-proxy` -> OPFS.
 */
function excludeLocalModelsFromDist(): Plugin {
  return {
    name: 'exclude-local-models-from-dist',
    apply: 'build',
    closeBundle() {
      const modelsDir = resolve(process.cwd(), 'dist', 'models');
      if (!existsSync(modelsDir)) return;
      for (const file of readdirSync(modelsDir)) {
        if (/\.(onnx|npz|pt|pkl)$/i.test(file)) {
          rmSync(resolve(modelsDir, file), { force: true });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [excludeLocalModelsFromDist()],
  server: {
    port: 5178,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    port: 4178,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
