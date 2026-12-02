import { defineConfig } from 'vitest/config';

// The bundle is served by WebView2 from a local folder (https://rickssh.local/), never from a
// network, so one small JS file and one CSS file is the fastest thing to load.
export default defineConfig({
  base: './',
  build: {
    outDir: '../src/RickSSH.App/wwwroot',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: 'node',
  },
});
