import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Only the manifest is used. Any caching worker left from an older version removes itself.
      injectRegister: null,
      selfDestroying: true,
      includeAssets: ['orbit-192.png', 'orbit-512.png', 'orbit-maskable-512.png', 'orbit-apple-180.png'],
      manifest: {
        id: '/',
        start_url: '/',
        scope: '/',
        name: 'Filament Manager',
        short_name: 'Filament Manager',
        description: 'Track your 3D printing filament usage, cost, and print history.',
        theme_color: '#131a26',
        background_color: '#131a26',
        display: 'standalone',
        orientation: 'portrait-primary',
        icons: [
          {
            src: '/orbit-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/orbit-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any'
          },
          {
            src: '/orbit-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api/]
      }
    })
  ],
  server: {
    port: 3000,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/media': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        ws: true,
      }
    }
  }
})
