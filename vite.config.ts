import { readFileSync, readdirSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'pdf-standard-fonts',
      generateBundle() {
        const dir = resolve(__dirname, 'node_modules/pdfjs-dist/standard_fonts');
        for (const name of readdirSync(dir))
          this.emitFile({
            type: 'asset',
            fileName: 'standard_fonts/' + name,
            source: readFileSync(resolve(dir, name)),
          });
      },
    },
  ],
  base: './',
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: { popup: resolve(__dirname, 'popup.html'), editor: resolve(__dirname, 'editor.html') },
    },
  },
});
