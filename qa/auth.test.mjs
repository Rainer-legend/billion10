import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hashSync } from 'bcryptjs';
import { createAuth } from '../server/auth.mjs';

test('记住密码仅在勾选后跨重启有效，退出、改密及满 30 天后失效', async t => {
  const root = mkdtempSync(join(tmpdir(), 'archive-remember-'));
  const users = join(root, 'users');
  const previous = process.env.FUND_USERS_FILE;
  process.env.FUND_USERS_FILE = users;
  const credentials = { username: 'admin', password: 'test-password' };
  writeFileSync(users, 'admin ' + hashSync(credentials.password, 4));
  const options = { cloud: false, port: 7101, databasePath: join(root, 'archive.sqlite') };
  let auth = createAuth(options);
  t.after(() => {
    auth.close();
    if (previous === undefined) delete process.env.FUND_USERS_FILE;
    else process.env.FUND_USERS_FILE = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const request = cookie => ({ headers: { cookie }, socket: { remoteAddress: '127.0.0.1' } });
  async function login(remember, old) {
    let cookie;
    const res = { setHeader: (_, value) => { cookie = value; } };
    assert.equal(await auth.login(request(old), res, { ...credentials, remember }), 200);
    assert.match(cookie, remember === true ? /Max-Age=2592000$/ : /Max-Age=43200$/);
    assert.match(cookie, /HttpOnly; SameSite=Lax/);
    return cookie.split(';')[0];
  }
  const regular = await login('true');
  const remembered = await login(true);
  auth.close();
  auth = createAuth(options);
  assert.equal(auth.current(request(regular)), null);
  assert.equal(auth.current(request(remembered)).user, 'admin');
  auth.logout(request(remembered), { setHeader: (_, value) => assert.match(value, /Max-Age=0$/) });
  assert.equal(auth.current(request(remembered)), null);
  const replaced = await login(true);
  await login(false, replaced);
  assert.equal(auth.current(request(replaced)), null);
  const persisted = await login(true);
  writeFileSync(users, 'admin ' + hashSync(credentials.password, 4));
  assert.equal(auth.current(request(persisted)), null);
  const expiring = await login(true);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 30 * 86400_000 });
  assert.equal(auth.current(request(expiring)), null);
});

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
