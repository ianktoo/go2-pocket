import { defineConfig } from 'vite';
import { robotProxyPlugin } from './src/proxy-plugin';

export default defineConfig({
  root: '.',
  build: {
    outDir: 'dist',
  },
  plugins: [robotProxyPlugin()],
  server: {
    // Single unified WebSocket upgrade proxy for the BLE backend
    // (HTTP paths still go through robotProxyPlugin)
    proxy: {
      // The MuJoCo-Go2 simulator (python -m go2.service --port 8399, or `npm run sim:mock`).
      // Proxied same-origin so the page needs no CORS changes in the simulator.
      '/sim': {
        target: process.env.GO2_SIM_URL ?? 'http://127.0.0.1:8399',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/sim/, ''),
      },
      '/ble-api/ws': {
        target: 'ws://127.0.0.1:5051',
        ws: true,
        rewrite: (path) => path.replace(/^\/ble-api/, ''),
      },
    },
    // Keep Vite's file watcher out of the decompiled APK trees —
    // they contain tens of thousands of smali files and blow past
    // Linux's default inotify watcher limit (ENOSPC).
    watch: {
      ignored: [
        '**/reverse_engineer/**',
        '**/_frontend_*/**',
        '**/node_modules/**',
        '**/.git/**',
        '**/dist/**',
      ],
    },
  },
});
