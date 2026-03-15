import http from 'node:http';
import { pathToFileURL } from 'node:url';

const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>Duel Feed</title></head>
<body><main><h1>Duel Feed Web</h1><p>MVP bootstrap server is running.</p></main></body></html>`;

export function createWebServer() {
  return http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok', service: 'web' }));
      return;
    }

    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: { code: 'RESOURCE_NOT_FOUND' } }));
  });
}

export function startWebServer({ host = '0.0.0.0', port = 3210 } = {}) {
  const server = createWebServer();
  server.listen(port, host, () => {
    console.log(`[web] listening on http://${host}:${port}`);
  });
  return server;
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const host = process.env.WEB_HOST ?? '0.0.0.0';
  const port = Number(process.env.WEB_PORT ?? 3210);
  startWebServer({ host, port });
}
