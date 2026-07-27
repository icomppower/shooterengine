import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { port: 3040 },
  build: { target: 'es2022', sourcemap: true },
});
