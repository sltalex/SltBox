import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const repoRoot = resolve(__dirname, '..');

export default defineConfig({
  root: repoRoot,
  base: './',
  assetsInclude: ['**/*.glb'],
  build: {
    target: ['chrome80'],
    outDir: resolve(__dirname, 'app/src/main/assets/web'),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: resolve(repoRoot, 'android-web.html'),
      },
    },
  },
});
