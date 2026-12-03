import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// GitHub Pages serves the site from /mountain3d/, so built asset URLs must be prefixed.
export default defineConfig({
  base: '/mountain3d/',
  plugins: [svelte()],
  build: {
    rollupOptions: {
      // Two pages: the invented mountain (index) and real terrain (real.html).
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        real: fileURLToPath(new URL('./real.html', import.meta.url)),
      },
    },
  },
});
