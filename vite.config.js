import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Everything (JS, CSS, favicon) is inlined into one standalone file: dist/compilation_maker.html
const renameOutput = () => ({
  name: 'rename-output',
  enforce: 'post',
  generateBundle(_, bundle) {
    const html = bundle['index.html'];
    if (html) html.fileName = 'compilation_maker.html';
  },
});

export default defineConfig({
  plugins: [viteSingleFile(), renameOutput()],
  build: { target: 'es2022', chunkSizeWarningLimit: 5000, assetsInlineLimit: 100000000 },
});
