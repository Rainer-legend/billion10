import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { compare } from 'bcryptjs';

const lifetime = 12 * 60 * 60;
const rememberedLifetime = 30 * 24 * 60 * 60;
const digest = value => createHash('sha256').update(value).digest('hex');
const minute = 60_000;
const maxAttempts = 5;

// 保持兼容原云端 users 文件。只读取服务端配置，不在业务数据库里保存账号。
function readUsers(file) {
  const users = new Map();
  for (const line of readFileSync(file, 'utf8').trim().split(/\r?\n/)) {
    const [name, hash] = line.split(/\s+/);
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || !/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(hash)) {
      throw new Error('登录账号配置格式不正确。');
    }
    users.set(name, hash);
  }
  if (!users.has('admin')) throw new Error('缺少管理员账号。');
  return users;
}

export function createAuth({ cloud, port, databasePath }) {
  const file = cloud ? '/etc/billion10/users' : (process.env.FUND_USERS_FILE || new URL('initial-users', import.meta.url));
  readUsers(file);
  const sessions = new Map();
  // 记住登录的凭证独立存放，不进入业务库的快照和 Git 同步。
  const sessionPath = databasePath + '.sessions.local';
  const saved = new DatabaseSync(sessionPath);
  chmodSync(sessionPath, 0o600);
  saved.exec(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user TEXT NOT NULL, account_version TEXT NOT NULL, until INTEGER NOT NULL
  )`);
  const find = saved.prepare('SELECT user, account_version AS version, until FROM sessions WHERE token_hash=?');
  const save = saved.prepare('INSERT INTO sessions(token_hash,user,account_version,until) VALUES(?,?,?,?)');
  const remove = saved.prepare('DELETE FROM sessions WHERE token_hash=?');
  const expire = saved.prepare('DELETE FROM sessions WHERE until<=?');
  const attempts = new Map();
  const name = cloud ? '__Host-b10' : 'b10_' + port;
  const flags = 'Path=/; HttpOnly; SameSite=Lax' + (cloud ? '; Secure' : '');
  const cookie = (value, age) => name + '=' + value + '; ' + flags + '; Max-Age=' + age;
  function token(req) {
    const value = req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
    return value && /^[0-9a-f]{64}$/.test(value) ? digest(value) : null;
  }

  function forget(key) {
    if (key && !sessions.delete(key)) remove.run(key);
  }

  const cleanup = setInterval(() => {
    const now = Date.now();
    expire.run(now);
    for (const [key, entry] of sessions) if (entry.until <= now) sessions.delete(key);
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  }, minute).unref();

  function current(req) {
    const key = token(req);
    if (!key) return null;
    const session = sessions.get(key) ?? find.get(key);
    if (!session) return null;
    // 账号被撤销或重置密码时，旧会话在下次请求立即失效。
    const hash = readUsers(file).get(session.user);
    if (session.until <= Date.now() || !hash || digest(hash) !== session.version) {
      forget(key);
      return null;
    }
    return { user: session.user, remainingMs: session.until - Date.now() };
  }

  async function login(req, res, body) {
    const ip = cloud ? req.headers['x-real-ip'] : req.socket.remoteAddress;
    let limit = attempts.get(ip);
    if (!limit || limit.until <= Date.now()) {
      limit = { count: 0, until: Date.now() + minute };
      attempts.set(ip, limit);
    }
    if (++limit.count > maxAttempts) {
      res.setHeader('Retry-After', Math.ceil((limit.until - Date.now()) / 1000));
      return 429;
    }
    const { username, password } = body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) return 401;
    const users = readUsers(file);
    const hash = users.get(username);
    const valid = await compare(password, hash || users.get('admin'));
    if (!valid || !hash) return 401;

    attempts.delete(ip);
    forget(token(req));
    const key = randomBytes(32).toString('hex');
    const remember = body.remember === true;
    const age = remember ? rememberedLifetime : lifetime;
    const until = Date.now() + age * 1000;
    if (remember) save.run(digest(key), username, digest(hash), until);
    else sessions.set(digest(key), { user: username, version: digest(hash), until });
    res.setHeader('Set-Cookie', cookie(key, age));
    return 200;
  }

  function logout(req, res) {
    forget(token(req));
    res.setHeader('Set-Cookie', cookie('', 0));
  }

  function close() {
    clearInterval(cleanup);
    saved.close();
  }

  return { current, login, logout, close };
}
