import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compare } from 'bcryptjs';

const lifetime = 12 * 60 * 60;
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

export function createAuth({ cloud, port }) {
  const file = cloud ? '/etc/billion10/users' : (process.env.FUND_USERS_FILE || new URL('initial-users', import.meta.url));
  readUsers(file);
  const sessions = new Map();
  const attempts = new Map();
  const name = cloud ? '__Host-b10' : 'b10_' + port;
  const flags = 'Path=/; HttpOnly; SameSite=Lax' + (cloud ? '; Secure' : '');
  const cookie = (value, age) => name + '=' + value + '; ' + flags + '; Max-Age=' + age;
  const token = req => req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(name + '='))?.slice(name.length + 1);

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of sessions) if (entry.until <= now) sessions.delete(key);
    for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
  }, minute).unref();

  function current(req) {
    const key = token(req);
    const session = sessions.get(key);
    if (!session) return null;
    // 账号被撤销或重置密码时，旧会话在下次请求立即失效。
    if (session.until <= Date.now() || readUsers(file).get(session.user) !== session.hash) {
      sessions.delete(key);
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
    sessions.delete(token(req));
    const key = randomBytes(32).toString('hex');
    sessions.set(key, { user: username, hash, until: Date.now() + lifetime * 1000 });
    res.setHeader('Set-Cookie', cookie(key, lifetime));
    return 200;
  }

  function logout(req, res) {
    sessions.delete(token(req));
    res.setHeader('Set-Cookie', cookie('', 0));
  }

  return { current, login, logout };
}
