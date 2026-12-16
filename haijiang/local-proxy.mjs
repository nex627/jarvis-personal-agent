// 本地联调代理（仅开发用）：把 /hj-api/* /mat-api/* 转到 9207/9208，
// 其余请求转给底座 8787。为什么不用 vite dev：vite 依赖预热会触发沙箱批量删除保护。
import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT || 5199);
const MAP = [
  { prefix: '/hj-api', target: 'http://127.0.0.1:9207' },
  { prefix: '/mat-api', target: 'http://127.0.0.1:9208' },
];
const FALLBACK = 'http://127.0.0.1:8787';

const server = http.createServer((req, res) => {
  const hit = MAP.find((m) => req.url.startsWith(m.prefix));
  const target = hit ? hit.target : FALLBACK;
  const path = hit ? req.url.slice(hit.prefix.length) || '/' : req.url;
  const u = new URL(target);
  const proxyReq = http.request(
    { hostname: u.hostname, port: u.port, path, method: req.method, headers: { ...req.headers, host: u.host } },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on('error', (e) => {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'proxy_failed', detail: String(e.message) }));
  });
  req.pipe(proxyReq);
});
server.listen(PORT, '127.0.0.1', () => console.log(`[proxy] http://127.0.0.1:${PORT}  hj-api→9207  mat-api→9208  else→8787`));
