import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hashSync } from 'bcryptjs';

test('登录前隐藏档案，登录后按账号授权，退出和撤销账号使旧会话失效', { timeout: 15000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'archive-auth-'));
  const accounts = join(root, 'users');
  const admin = 'admin ' + hashSync('test-admin', 4);
  writeFileSync(accounts, admin + '\nreader ' + hashSync('test-reader', 4));
  const server = spawn(process.execPath, ['server/index.mjs', '--port', '0'], {
    env: { ...process.env, NODE_ENV: 'production', FUND_DB_PATH: join(root, 'empty.sqlite'), FUND_USERS_FILE: accounts, FUND_DB_GIT_SYNC: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, 'exit');
    }
    rmSync(root, { recursive: true, force: true });
  });
  const [banner] = await once(server.stdout, 'data');
  const base = banner.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const get = (path, cookie = '') => fetch(base + path, { redirect: 'manual', headers: { cookie } });
  const post = (path, body, cookie = '', origin = base) => fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', origin, cookie },
    body: JSON.stringify(body),
  });
  assert.equal((await get('/?fund=110022')).headers.get('location'), '/login?fund=110022');
  assert.equal((await get('/login')).status, 200);
  for (const path of ['/api/session', '/api/overview', '/api/funds', '/api/posts', '/api/runs', '/data/fund-comments.sqlite']) {
    assert.equal((await get(path)).status, 401, path);
  }
  assert.equal((await post('/api/sync', {})).status, 401);
  const failed = await post('/api/login', { username: 'admin', password: 'wrong' });
  assert.equal(failed.status, 401);
  assert.equal(failed.headers.get('set-cookie'), null);

  async function login(username) {
    const res = await post('/api/login', { username, password: 'test-' + username });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /HttpOnly/);
    return cookie.split(';')[0];
  }
  const owner = await login('admin');
  assert.equal((await (await get('/api/overview', owner)).json()).access.canWrite, true);
  assert.equal((await post('/api/logout', {}, owner, 'https://other.invalid')).status, 403);
  assert.equal((await post('/api/logout', {}, owner)).status, 200);
  assert.equal((await get('/api/overview', owner)).status, 401);

  const viewer = await login('reader');
  assert.equal((await get('/api/funds', viewer)).status, 200);
  assert.equal((await post('/api/sync', {}, viewer)).status, 403);
  writeFileSync(accounts, admin);
  assert.equal((await get('/api/funds', viewer)).status, 401);
});
