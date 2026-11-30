import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'WEB_');
  const target = env.WEB_API_TARGET || 'http://127.0.0.1:8080';

  return {
    server: {
      proxy: {
        '/api/v1': {
          target,
          changeOrigin: true,
          rewrite: env.WEB_API_STRIP_PREFIX === 'true'
            ? (path) => path.slice('/api/v1'.length)
            : undefined,
        },
      },
    },
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: './src/__tests__/setup.js',
      testTimeout: 15000,
    },
  };
});
