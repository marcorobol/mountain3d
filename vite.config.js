import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// GitHub Pages serves the site from /mountain3d/, so built asset URLs must be prefixed.
export default defineConfig({
  base: '/mountain3d/',
  plugins: [svelte()],
});
