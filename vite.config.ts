import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  server: {
    proxy: {
      '/api': `http://localhost:${process.env.API_PORT ?? 3001}`,
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'maskable_icon.png'],
      manifest: {
        name: 'Fuelog',
        short_name: 'Fuelog',
        description: 'Track vehicle fuel consumption and costs.',
        theme_color: '#161826',
        background_color: '#161826',
        display: 'standalone',
        orientation: 'portrait-primary',
        icons: [
          {
            src: 'icon-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: 'icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: 'maskable_icon_x48.png',
            sizes: '48x48',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x72.png',
            sizes: '72x72',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x96.png',
            sizes: '96x96',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x128.png',
            sizes: '128x128',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x384.png',
            sizes: '384x384',
            type: 'image/png',
            purpose: 'maskable'
          },
          {
            src: 'maskable_icon_x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ],
        shortcuts: [
          {
            name: 'Quick Log',
            short_name: 'Log',
            description: 'Log new fuel entry',
            url: '/',
            icons: [{ src: 'icon-192x192.png', sizes: '192x192' }]
          },
          {
            name: 'History',
            short_name: 'History',
            description: 'View fuel history',
            url: '/history',
            icons: [{ src: 'icon-192x192.png', sizes: '192x192' }]
          },
          {
            name: 'Log Service',
            short_name: 'Service',
            description: 'Log a vehicle service or maintenance entry',
            url: '/?type=service',
            icons: [{ src: 'icon-192x192.png', sizes: '192x192' }]
          }
        ]
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        // Route-specific heavyweights (map renderer + its worker, PDF export,
        // html2canvas) are not precached: every install would otherwise
        // download ~2 MB the user may never need. They are cached on first
        // use by the runtime rule below, so they still work offline after.
        globIgnores: [
          '**/vendor-maplibre-*.js',
          '**/maplibre-gl-worker-*.js',
          '**/vendor-pdf-*.js',
          '**/vendor-canvas-*.js',
        ],
        runtimeCaching: [
          {
            // Hashed build assets never change, so cache-first is safe.
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.startsWith('/assets/') && url.pathname.endsWith('.js'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'lazy-chunks',
              expiration: { maxEntries: 40, maxAgeSeconds: 60 * 60 * 24 * 60 },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // <== 365 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gstatic-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365 // <== 365 days
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          },
          {
            urlPattern: ({ url }) => url.origin === 'https://api.frankfurter.app',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'frankfurter-api-cache',
              networkTimeoutSeconds: 5,
              backgroundSync: {
                name: 'frankfurter-sync-queue',
                options: {
                  maxRetentionTime: 24 * 60 // Retry for 24 hours
                }
              },
              cacheableResponse: {
                statuses: [0, 200]
              }
            }
          }
        ]
      }
    })
  ],
  // maplibre-gl's worker is loaded as an ES module (`new Worker(url, { type:
  // 'module' })`), so the bundled worker has to be ESM too. Vite emits workers
  // as IIFE by default, which fails to load.
  worker: {
    format: 'es',
  },
  // maplibre-gl resolves its worker from import.meta.url at runtime, which the
  // dep pre-bundler rewrites, breaking the worker under `npm run dev`.
  // VectorBasemap overrides the URL via setWorkerUrl, but excluding the package
  // keeps dev's module graph aligned with the bundled worker.
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Keep react, react-dom, react-router-dom, react-helmet-async in the main bundle
            // to avoid runtime resolution issues.
            if (id.includes('react') || id.includes('scheduler')) {
              return null;
            }
            if (id.includes('firebase')) return 'vendor-firebase';
            if (id.includes('recharts')) return 'vendor-recharts';
            if (id.includes('lucide-react')) return 'vendor-lucide';
            if (id.includes('jspdf') || id.includes('jspdf-autotable')) return 'vendor-pdf';
            if (id.includes('html2canvas')) return 'vendor-canvas';
            if (id.includes('dompurify')) return 'vendor-sanitize';
            if (id.includes('@google/genai')) return 'vendor-ai';
            // maplibre-gl is a WebGL renderer imported only by the map
            // components, which load only on map-bearing routes. Left in the
            // catch-all vendor-libs chunk it would be downloaded by every page;
            // as its own chunk it is also kept out of the precache (globIgnores).
            if (id.includes('maplibre')) return 'vendor-maplibre';
            return 'vendor-libs';
          }
        }
      }
    }
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**', 'functions/**', 'firebase/**', '.claude/**'],
    reporters: ['default', 'junit'],
    outputFile: {
      junit: './test-results/junit.xml',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      exclude: [
        '**/node_modules/**',
        '**/dist/**',
        '**/e2e/**',
        'src/test/**',
        '**/*.config.*',
        '**/*.d.ts'
      ]
    }
  }
})
