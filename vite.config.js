import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// Preset themes live as individual CSS files in ./themes so users can inspect,
// copy or add to them. They are copied verbatim to dist/themes at build time
// and served at ./themes/<name>.css by the app.
function yttriumThemesPlugin() {
  const srcDir = path.join(rootDir, 'themes');
  const outDir = path.join(rootDir, 'dist', 'themes');

  const copyThemes = () => {
    if (!fs.existsSync(srcDir)) return;
    fs.mkdirSync(outDir, { recursive: true });
    for (const file of fs.readdirSync(srcDir)) {
      if (file.endsWith('.css')) {
        fs.copyFileSync(path.join(srcDir, file), path.join(outDir, file));
      }
    }
  };

  const serveThemes = (req, res, next) => {
    if (req.url && req.url.startsWith('/themes/')) {
      const name = path.basename(req.url.split('?')[0]);
      const file = path.join(srcDir, name);
      if (name.endsWith('.css') && fs.existsSync(file)) {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        fs.createReadStream(file).pipe(res);
        return;
      }
    }
    next();
  };

  return {
    name: 'yttrium-themes',
    configureServer(server) {
      server.middlewares.use(serveThemes);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveThemes);
    },
    closeBundle() {
      copyThemes();
    },
  };
}

export default defineConfig({
  base: './',
  clearScreen: false,
  plugins: [yttriumThemesPlugin()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2021',
    sourcemap: false,
    minify: 'esbuild',
    chunkSizeWarningLimit: 1000,
  },
});
