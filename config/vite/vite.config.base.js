import { defineConfig, createLogger } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'
import babel from '@rollup/plugin-babel'
// import enhancedTreeShaking from './plugins/enhanced-tree-shaking.js'

// Base configuration shared across all builds
export const createBaseConfig = (browser, options = {}) => {
  const isProduction = process.env.NODE_ENV === 'production'
  const isDevelopment = !isProduction
  const isWatchMode = process.env.VITE_WATCH_MODE === 'true'

  if (!process.env.VITEST) {
    console.log(`🔧 Creating base config for ${browser} (${isProduction ? 'production' : 'development'} mode)${isWatchMode ? ' [WATCH MODE]' : ''}`);
  }

  const customLogger = createLogger();
  const originalWarn = customLogger.warn;
  customLogger.warn = (msg, options) => {
    const allowedSuppressedFiles = [
      'src/shared/logging/GlobalDebugState.js',
      'src/shared/error-management/ErrorTypes.js',
      'src/shared/storage/core/StorageCore.js',
      'src/shared/error-management/ErrorMatcher.js',
      'src/shared/error-management/ErrorHandler.js',
      'src/utils/i18n/LanguagePackLoader.js',
      'src/utils/i18n/LazyLanguageLoader.js',
      'src/utils/i18n/languages.js',
      'src/utils/i18n/i18n.js'
    ];

    if (
      msg.includes('DYNAMIC_IMPORT_WILL_NOT_MOVE_MODULE') ||
      msg.includes('dynamic import will not move module')
    ) {
      const isIntentional = allowedSuppressedFiles.some(file => msg.includes(file));
      if (isIntentional) {
        return;
      }
    }

    originalWarn(msg, options);
  };

  return defineConfig({
    customLogger,
    publicDir: resolve(process.cwd(), 'src/public'),
    plugins: [
      vue({
        template: {
          compilerOptions: {
            // Allow translate-it- prefixed custom elements for CSP compatibility
            isCustomElement: (tag) => tag.startsWith('translate-it-'),
            // Compile templates at build time to avoid runtime innerHTML usage
            whitespace: 'preserve',
            // Disable runtime compilation for CSP compliance
            isRuntimeTemplateCompiled: true
          }
        }
      }),
      babel({
        babelHelpers: 'bundled',
        plugins: [
          ['@babel/plugin-proposal-decorators', { legacy: true }]
        ]
      }),
      // enhancedTreeShaking({
      //   include: ['src/**/*.{js,vue}'],
      //   exclude: ['node_modules/**']
      // }),
      ...(options.extraPlugins || [])
    ],

    // browser-specific definitions
    define: {
      __BROWSER__: JSON.stringify(browser),
      __BUILD_YEAR__: new Date().getFullYear(),
      __IS_PRODUCTION__: isProduction,
      __IS_DEVELOPMENT__: isDevelopment,
      __VUE_OPTIONS_API__: false,
      __VUE_PROD_DEVTOOLS__: false, // Disable devtools to avoid eval
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
      'process.env.BROWSER': `"${browser}"`,
      'process.env.NODE_ENV': `"${process.env.NODE_ENV || 'development'}"`,
      ...(options.extraDefines || {})
    },
    
    resolve: {
      alias: {
        '@': resolve(process.cwd(), 'src'),
        '@components': resolve(process.cwd(), 'src/components'),
        '@views': resolve(process.cwd(), 'src/apps'),
        '@store': resolve(process.cwd(), 'src/store'),
        '@composables': resolve(process.cwd(), 'src/composables'),
        '@utils': resolve(process.cwd(), 'src/utils'),
        '@providers': resolve(process.cwd(), 'src/features/translation/providers'),
        '@assets': resolve(process.cwd(), 'src/assets')
      }
    },

    build: {
      outDir: options.outDir || `dist/${browser}`,
      emptyOutDir: true,
      copyPublicDir: false,
      // Force clean rebuild in watch mode
      watch: isWatchMode ? {
        clearScreen: false
      } : undefined,
      rollupOptions: {
        onwarn(warning, warn) {
          // Surgically suppress DYNAMIC_IMPORT_WILL_NOT_MOVE_MODULE warnings ONLY for intentional core-shared modules in whitelist
          if (warning.code === 'DYNAMIC_IMPORT_WILL_NOT_MOVE_MODULE') {
            const allowedSuppressedFiles = [
              'src/shared/logging/GlobalDebugState.js',
              'src/shared/error-management/ErrorTypes.js',
              'src/shared/storage/core/StorageCore.js',
              'src/shared/error-management/ErrorMatcher.js',
              'src/shared/error-management/ErrorHandler.js',
              'src/utils/i18n/LanguagePackLoader.js',
              'src/utils/i18n/LazyLanguageLoader.js',
              'src/utils/i18n/languages.js',
              'src/utils/i18n/i18n.js'
            ];
            
            const isIntentional = allowedSuppressedFiles.some(file => warning.message?.includes(file));
            if (isIntentional) {
              return;
            }
          }
          warn(warning);
        },
        onLog(level, log, defaultHandler) {
          // Surgically suppress DYNAMIC_IMPORT_WILL_NOT_MOVE_MODULE warnings ONLY for intentional core-shared modules in whitelist (Rolldown compatibility)
          if (level === 'warn' && log.code === 'DYNAMIC_IMPORT_WILL_NOT_MOVE_MODULE') {
            const allowedSuppressedFiles = [
              'src/shared/logging/GlobalDebugState.js',
              'src/shared/error-management/ErrorTypes.js',
              'src/shared/storage/core/StorageCore.js',
              'src/shared/error-management/ErrorMatcher.js',
              'src/shared/error-management/ErrorHandler.js',
              'src/utils/i18n/LanguagePackLoader.js',
              'src/utils/i18n/LazyLanguageLoader.js',
              'src/utils/i18n/languages.js',
              'src/utils/i18n/i18n.js'
            ];
            
            const isIntentional = allowedSuppressedFiles.some(file => log.message?.includes(file));
            if (isIntentional) {
              return;
            }
          }
          defaultHandler(level, log);
        },
        output: {
          minify: (isProduction && !isWatchMode) ? {
            compress: {
              dropConsole: true,
              dropDebugger: true
            },
            mangle: {
              reserved: ['safeConsole', 'SafeConsole']
            },
            codegen: {
              legalComments: 'none'
            }
          } : undefined,
          // Optimized chunk strategy: Let Vite handle the complex dependency graph
          // while keeping heavy third-party libs and data separate.
          manualChunks: (id) => {
            // 1. Vendor Chunks (Third-party libraries)
            if (id.includes('node_modules')) {
              if (id.includes('vue') && !id.includes('vue-router')) {
                return 'vendor/vue-core'
              }
              if (id.includes('vue-router')) {
                return 'vendor/vue-router'
              }
              if (id.includes('pinia')) {
                return 'vendor/vue-core'
              }
              if (id.includes('@vueuse')) {
                return 'vendor/vue-utils'
              }
              return 'vendor/vendor'
            }
            
            // 2. Heavy Background Providers
            if (id.includes('src/core/background/providers/')) {
              const providerMatch = id.match(/providers\/(.+?)Provider/)
              if (providerMatch) {
                return `background/provider-${providerMatch[1].toLowerCase()}`
              }
            }

            // 3. Independent Feature Modules (Lazy by nature)
            if (id.includes('src/features/screen-capture') || id.includes('ScreenCapture')) {
              return 'features/feature-capture'
            }
            if ((id.includes('src/features/subtitle-translation') || id.includes('src/apps/subtitle')) && !id.includes('node_modules')) {
              return 'features/feature-subtitle'
            }

            // 4. Large Language Data (Keeps the main bundle small)
            if (id.includes('src/utils/i18n/locales/')) {
              const localeMatch = id.match(/locales\/([a-z0-9-]+)\.json$/);
              if (localeMatch) return `locales/${localeMatch[1]}`;
            }
            if (id.includes('languages.js')) {
              if (id.includes('translation')) return 'languages/translation-data';
              if (id.includes('tts')) return 'languages/tts-data';
            }

            // 5. Shared Core Systems (Store, Shared Composables, Utils, and Shared modules)
            // Grouped into a single manual chunk to prevent circular dependency errors across chunk boundaries,
            // while completely extracting them from lazy-loaded feature chunks.
            if (
              (id.includes('src/shared/') || 
               id.includes('src/store/') || 
               id.includes('src/composables/') ||
               id.includes('src/utils/') ||
               id.includes('src/features/settings/') ||
               id.includes('src/features/translation/composables/') ||
               id.includes('src/components/shared/') ||
               id.includes('ThemeSelector.vue') ||
               id.includes('ProviderConstants.js') ||
               id.includes('ProviderManifest.js') ||
               id.includes('ProviderConfigurations.js') ||
               id.includes('textDirection.js')) && 
              !id.includes('node_modules')
            ) {
              return 'core/core-shared'
            }
          },
          
          chunkFileNames: 'js/[name].[hash].js',
          assetFileNames: (assetInfo) => {
            const info = assetInfo.name.split('.')
            const ext = info[info.length - 1]
            
            if (/\.(css)$/i.test(assetInfo.name)) {
              return 'css/[name].[hash].[ext]'
            }
            
            if (/\.(png|jpe?g|svg|gif|webp|avif)$/i.test(assetInfo.name)) {
              return 'images/[name].[hash].[ext]'
            }
            
            if (/\.(woff2?|eot|ttf|otf)$/i.test(assetInfo.name)) {
              return 'fonts/[name].[hash].[ext]'
            }
            
            return 'assets/[name].[hash].[ext]'
          }
        }
      },
      
      target: 'esnext',
      minify: (isProduction && !isWatchMode) ? 'oxc' : false,
      
      sourcemap: isDevelopment,
      chunkSizeWarningLimit: browser === 'chrome' ? 100 : 200, 
      
      cssCodeSplit: false,
      cssMinify: isProduction,
      assetsInlineLimit: 4096,
      reportCompressedSize: isProduction
    },

    css: {
      devSourcemap: isDevelopment,
      preprocessorOptions: {
        scss: {
          outputStyle: isProduction ? 'compressed' : 'expanded'
        }
      }
    },
    
    server: {
      port: browser === 'chrome' ? 3000 : 3001,
      open: false,
      cors: true,
      fs: {
        strict: false
      },
      watch: {
        usePolling: false,
        interval: 100
      }
    },

    optimizeDeps: {
      include: [
        'vue',
        'pinia',
        '@vueuse/core'
      ],
      exclude: [
        'src/core/background/providers',
        'src/providers/implementations',
        'src/capture',
        'src/subtitle'
      ],
      force: isWatchMode
    },
    
    esbuild: {
      drop: (isProduction && !isWatchMode) ? ['console', 'debugger'] : [],
      legalComments: 'none',
      treeShaking: true,
      exclude: [
        '**/*.test.js',
        '**/*.spec.js',
        '**/__tests__/**',
        '**/tests/**',
        '**/__mocks__/**'
      ]
    }
  })
}

// Default export for compatibility
export default createBaseConfig('vue')
