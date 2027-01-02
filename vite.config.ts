import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const isGitHubPages = process.env.GITHUB_ACTIONS === 'true';
  const basePath = process.env.VITE_BASE_PATH || (isGitHubPages ? '/siskor-ski-main/' : '/');

  return {
    base: basePath,
    build: {
      rollupOptions: {
        input: {
          legacy: path.resolve(__dirname, 'index.html'),
          workspace: path.resolve(__dirname, 'workspace.html'),
          studentDetail: path.resolve(__dirname, 'student-detail.html'),
          secureGradebook: path.resolve(__dirname, 'secure-gradebook.html'),
          gasIdentityCheck: path.resolve(__dirname, 'gas-identity-check.html'),
          gasIsolationCheck: path.resolve(__dirname, 'gas-isolation-check.html'),
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
