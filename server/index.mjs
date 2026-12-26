import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { ArchiveStore } from './db.mjs';
import { cancelActiveSync, refreshPostDetail, startSync } from './sync.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const store = new ArchiveStore();
store.interruptRunningRuns();
const args = process.argv.slice(2);
const port = Number(argument(args, 'port') || process.env.PORT || 7100);
const host = argument(args, 'host') || '127.0.0.1';
const isProduction = process.env.NODE_ENV === 'production';

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (isProduction) serveStatic(req, res, url.pathname);
    else vite.middlewares(req, res, () => {
      if (!res.writableEnded) sendJson(res, 404, { error: '页面不存在。' });
    });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, error.message?.includes('已有采集') ? 409 : 500, { error: error.message || '服务器错误。' });
    else res.end();
  }
});

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const query = Object.fromEntries(url.searchParams.entries());
  if (req.method === 'GET' && pathname === '/api/health') return sendJson(res, 200, { ok: true, database: path.basename(store.databasePath) });
  if (req.method === 'GET' && pathname === '/api/overview') return sendJson(res, 200, store.overview());
  if (req.method === 'GET' && pathname === '/api/funds') return sendJson(res, 200, store.listFunds(query));
  if (req.method === 'GET' && pathname === '/api/posts') return sendJson(res, 200, store.listPosts(query));
  if (req.method === 'GET' && pathname === '/api/runs') return sendJson(res, 200, { items: store.listRuns(query.limit) });

  let match = pathname.match(/^\/api\/funds\/([0-9]{6})$/);
  if (req.method === 'GET' && match) {
    const fund = store.getFund(match[1]);
    return fund ? sendJson(res, 200, fund) : sendJson(res, 404, { error: '基金不存在。' });
  }

  match = pathname.match(/^\/api\/posts\/(\d+)$/);
  if (req.method === 'GET' && match) {
    const post = store.getPost(Number(match[1]), query.replyPage, query.replyPageSize);
    return post ? sendJson(res, 200, post) : sendJson(res, 404, { error: '评论不存在。' });
  }

  match = pathname.match(/^\/api\/posts\/(\d+)\/refresh$/);
  if (req.method === 'POST' && match) {
    const result = await refreshPostDetail(store, Number(match[1]));
    return sendJson(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && pathname === '/api/sync') {
    const body = await readJsonBody(req);
    const runId = startSync(store, body);
    return sendJson(res, 202, { ok: true, runId });
  }

  match = pathname.match(/^\/api\/sync\/(\d+)\/cancel$/);
  if (req.method === 'POST' && match) {
    const runId = Number(match[1]);
    if (!store.getRun(runId)) return sendJson(res, 404, { error: '任务不存在。' });
    store.requestCancel(runId);
    cancelActiveSync(runId);
    return sendJson(res, 202, { ok: true });
  }

  sendJson(res, 404, { error: '接口不存在。' });
}

let vite;
if (!isProduction) {
  const { createServer } = await import('vite');
  vite = await createServer({
    root,
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
}

server.listen(port, host, () => {
  console.log(`基金评论档案：http://${host}:${port}/`);
  console.log(`SQLite：${store.databasePath}`);
});

async function shutdown() {
  await vite?.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readJsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 65536) throw new Error('请求内容过大。');
  }
  if (!body) return {};
  try { return JSON.parse(body); } catch { throw new Error('请求 JSON 格式无效。'); }
}

function serveStatic(req, res, pathname) {
  const dist = path.join(root, 'dist');
  let file = path.resolve(dist, `.${decodeURIComponent(pathname)}`);
  if (!file.startsWith(dist)) return sendJson(res, 403, { error: '禁止访问。' });
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(dist, 'index.html');
  if (!existsSync(file)) return sendJson(res, 503, { error: '尚未构建前端，请先运行 npm run build。' });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
}

function argument(args, name) {
  const index = args.indexOf(`--${name}`);
  if (index >= 0) return args[index + 1];
  return args.find((item) => item.startsWith(`--${name}=`))?.split('=')[1];
}
