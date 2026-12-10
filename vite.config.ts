import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {pathToFileURL} from 'url';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Dev-only adapter so /api/auth, /api/login, and /api/save execute the real
      // Cloudflare Pages Functions during local preview (not bundled into production).
      {
        name: 'cloudflare-pages-functions-dev',
        apply: 'serve',
        configureServer(server) {
          const routeMap: Record<string, string> = {
            '/api/auth': path.resolve(__dirname, 'functions/api/auth.js'),
            '/api/login': path.resolve(__dirname, 'functions/api/login.js'),
            '/api/save': path.resolve(__dirname, 'functions/api/save.js'),
          };

          server.middlewares.use(async (req, res, next) => {
            const rawUrl = req.url || '/';
            const pathname = rawUrl.split('?')[0];
            const fnPath = routeMap[pathname];
            if (!fnPath) {
              next();
              return;
            }

            try {
              const mod = await import(`${pathToFileURL(fnPath).href}`);
              const method = (req.method || 'GET').toUpperCase();
              const handler =
                method === 'GET'
                  ? mod.onRequestGet
                  : method === 'POST'
                    ? mod.onRequestPost
                    : null;

              if (typeof handler !== 'function') {
                res.statusCode = 405;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify({error: 'Metode ikke tillatt.'}));
                return;
              }

              const chunks: Buffer[] = [];
              if (method !== 'GET' && method !== 'HEAD') {
                for await (const chunk of req) {
                  chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
                }
              }

              const host = req.headers.host || 'localhost:3000';
              const protoHeader = req.headers['x-forwarded-proto'];
              const proto =
                typeof protoHeader === 'string'
                  ? protoHeader.split(',')[0].trim()
                  : host.startsWith('localhost') || host.startsWith('127.0.0.1')
                    ? 'http'
                    : 'https';
              const fullUrl = `${proto}://${host}${rawUrl}`;

              const headers = new Headers();
              for (const [k, v] of Object.entries(req.headers)) {
                if (typeof v === 'string') {
                  headers.set(k, v);
                } else if (Array.isArray(v)) {
                  headers.set(k, v.join(', '));
                }
              }
              if (!headers.has('CF-Connecting-IP') && req.socket?.remoteAddress) {
                headers.set('CF-Connecting-IP', req.socket.remoteAddress);
              }

              const webRequest = new Request(fullUrl, {
                method,
                headers,
                body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
              });

              const isLocalhost = host.startsWith('localhost') || host.startsWith('127.0.0.1');
              const devEnv = {
                ...process.env,
                APP_URL: isLocalhost ? undefined : process.env.APP_URL,
              };

              const webResponse: Response = await handler({
                request: webRequest,
                env: devEnv,
              });

              res.statusCode = webResponse.status;
              const setCookies =
                typeof webResponse.headers.getSetCookie === 'function'
                  ? webResponse.headers.getSetCookie()
                  : [];
              webResponse.headers.forEach((value, key) => {
                if (key.toLowerCase() !== 'set-cookie') {
                  res.setHeader(key, value);
                }
              });
              if (setCookies.length > 0) {
                res.setHeader('Set-Cookie', setCookies);
              }
              const responseBody = Buffer.from(await webResponse.arrayBuffer());
              res.end(responseBody);
            } catch {
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(JSON.stringify({error: 'Intern serverfeil.'}));
            }
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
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
          const rootContentJson = path.resolve(__dirname, 'content.json');
          const distContentJson = path.resolve(distDir, 'content.json');
          if (fs.existsSync(distDir) && fs.existsSync(rootContentJson)) {
            fs.copyFileSync(rootContentJson, distContentJson);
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
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
