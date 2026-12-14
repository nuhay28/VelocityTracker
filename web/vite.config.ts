import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backendUrl = process.env.VITE_API_ORIGIN ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-map': ['maplibre-gl'],
          'vendor-socket': ['socket.io-client'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/auth': { target: backendUrl, changeOrigin: true },
      '/users': { target: backendUrl, changeOrigin: true },
      '/routes': { target: backendUrl, changeOrigin: true },
      '/graph': { target: backendUrl, changeOrigin: true },
      '/ml': { target: backendUrl, changeOrigin: true },
      '/buses': { target: backendUrl, changeOrigin: true },
      '/tracking': { target: backendUrl, changeOrigin: true },
      '/api': { target: backendUrl, changeOrigin: true },
      '/reports': { target: backendUrl, changeOrigin: true },
      '/assistant': { target: backendUrl, changeOrigin: true },
      '/uploads': { target: backendUrl, changeOrigin: true },
      '/health': { target: backendUrl, changeOrigin: true },
      '/socket.io': { target: backendUrl, changeOrigin: true, ws: true },
    },
  },
});
