import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chmodSync, existsSync, lstatSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { commentSource, SourceError } from './sources.mjs';
import { createAuth } from './auth.mjs';
import { ArchiveStore } from './db.mjs';
import { cancelActiveSync, refreshPostDetail, startSync } from './sync.mjs';
import { startScheduler } from './scheduler.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const port = Number(argument(args, 'port') || process.env.PORT || 7100);
const host = argument(args, 'host') || '127.0.0.1';
const isProduction = process.env.NODE_ENV === 'production';
const cloud = args.includes('--cloud');
const origin = process.env.FUND_CLOUD_ORIGIN;
const socketPath = '/run/billion10/http.sock';
if (cloud) {
  if (!isProduction || !origin || !origin.startsWith('https://') || new URL(origin).origin !== origin ||
      !process.env.FUND_DB_PATH || process.env.FUND_DB_GIT_SYNC !== '0') {
    throw new Error('请使用云端部署配置启动，检查 HTTPS 站点、数据卷与 Git 同步设置。');
  }
  // 此目录仅由单实例应用和认证网关共享，异常退出可能留下旧套接字。
  if (lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socketPath);
}
const store = new ArchiveStore();
const session = createAuth({ cloud, port, databasePath: store.databasePath });
store.interruptRunningRuns({ exclusive: cloud });
let scheduler;
let scheduleError;

const loginAssets = new Map([
  ['/login', ['login.html', 'text/html']],
  ['/login/style.css', ['style.css', 'text/css']],
  ['/login/form.js', ['form.js', 'text/javascript']],
  ['/login/lines.svg', ['lines.svg', 'image/svg+xml']],
]);

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    const { pathname } = url;
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading && pathname === '/api/health') return sendJson(res, 200, { ok: true });
    const account = session.current(req);
    if (!account && !reading && pathname !== '/api/login' && pathname !== '/api/logout') {
      return sendJson(res, 401, { error: '请先登录。' });
    }
    if (!reading) {
      const expected = cloud ? origin : 'http://' + req.headers.host;
      if ((req.headers.origin && req.headers.origin !== expected) || (cloud && !req.headers.origin) ||
          !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
        return sendJson(res, 403, { error: '请从本站发起操作。' });
      }
    }
    if (req.method === 'POST' && pathname === '/api/login') {
      let body;
      try { body = await readJsonBody(req); }
      catch { return sendJson(res, 400, { error: '登录请求格式无效。' }); }
      const status = await session.login(req, res, body);
      if (status === 429) return sendJson(res, 429, { error: '尝试次数过多，请稍后再试。' });
      if (status === 401) return sendJson(res, 401, { error: '用户名或密码错误，请重新输入。' });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/logout') {
      session.logout(req, res);
      return sendJson(res, 200, { ok: true });
    }
    if (reading && loginAssets.has(pathname)) {
      if (account && pathname === '/login') return redirect(res, '/');
      const [file, type] = loginAssets.get(pathname);
      res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
      res.setHeader('Content-Type', type + '; charset=utf-8');
      res.end(readFileSync(path.join(root, 'server/login', file)));
      return;
    }
    if (!account) {
      if (reading && !pathname.startsWith('/api/') && (pathname === '/' || req.headers.accept?.includes('text/html'))) {
        const fund = url.searchParams.get('fund');
        return redirect(res, /^\d{6}$/.test(fund || '') ? '/login?fund=' + fund : '/login');
      }
      return sendJson(res, 401, { error: '请先登录。' });
    }
    if (!reading && account.user !== 'admin') return sendJson(res, 403, { error: '只读账号不能修改档案。' });
    if (reading && pathname === '/api/session') return sendJson(res, 200, account);
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url, account.user);
      return;
    }
    if (isProduction) serveStatic(req, res, url.pathname);
    else vite.middlewares(req, res, () => {
      if (!res.writableEnded) sendJson(res, 404, { error: '页面不存在。' });
    });
  } catch (error) {
    if (error instanceof SourceError && !res.headersSent) {
      return sendJson(res, error.pause ? 409 : 502, { error: error.message });
    }
    console.error(error);
    if (!res.headersSent) sendJson(res, error.message?.includes('已有采集') ? 409 : 500, { error: error.message || '服务器错误。' });
    else res.end();
  }
});

async function handleApi(req, res, url, user) {
  const pathname = url.pathname;
  const query = Object.fromEntries(url.searchParams.entries());
  if (req.method === 'GET' && pathname === '/api/overview') {
    const overview = store.overview();
    overview.commentSource = commentSource();
    if (user === 'admin') overview.schedule = scheduleError || scheduler?.describe();
    overview.access = { user, canWrite: user === 'admin', cloud };
    return sendJson(res, 200, overview);
  }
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
    server: {
      middlewareMode: true,
      hmr: { server },
      cors: false,
      fs: { allow: ['src', 'index.html', 'node_modules'] },
    },
    appType: 'spa',
  });
}

server.listen(cloud ? { path: socketPath } : { port, host }, () => {
  if (cloud) chmodSync(socketPath, 0o660);
  console.log(`基金评论档案：${cloud ? origin : `http://${host}:${server.address().port}`}/`);
  console.log(`SQLite：${store.databasePath}`);
  try {
    scheduler = startScheduler(store);
    if (scheduler) console.log('[定时采集]', scheduler.describe());
  } catch (error) {
    scheduleError = '定时采集未启动。' + error.message;
    console.error(scheduleError);
  }
});

async function shutdown() {
  await scheduler?.stop();
  await vite?.close();
  server.close(() => {
    session.close();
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
  if (file !== dist && !file.startsWith(dist + path.sep)) return sendJson(res, 403, { error: '禁止访问。' });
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
