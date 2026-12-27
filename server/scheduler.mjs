import { commentSource } from './sources.mjs';
import { executeSync, getActiveSync, normalizeConfig } from './sync.mjs';

const labels = { latest: '最新列表', backfill: '历史列表', repair: '补原帖' };
const time = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});

function integer(value, fallback, min, max, name) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(name + '须为 ' + min + ' 至 ' + max + ' 的整数。');
  }
  return Number(value);
}

export function readSchedule(env = process.env) {
  if (!env.FUND_SCHEDULE) return null;
  const slots = new Map();
  for (const entry of env.FUND_SCHEDULE.split(',')) {
    const match = entry.trim().match(/^((?:[01]\d|2[0-3]):[0-5]\d)=(latest|backfill|repair)$/);
    if (!match || slots.has(match[1]) || slots.size >= 6) {
      throw new Error('每天最多 6 个不重复时刻，格式如 08:30=latest,20:30=repair。');
    }
    slots.set(match[1], match[2]);
  }
  if (![...slots.values()].includes('repair')) throw new Error('请至少安排一个 repair 时段补采原帖正文。');
  const fundCode = env.FUND_SCHEDULE_FUND ?? '';
  if (env.FUND_SCHEDULE_FUND !== undefined && !/^\d{6}$/.test(fundCode)) throw new Error('定时基金代码必须为六位数字。');
  const { from } = normalizeConfig({ mode: 'repair', from: env.FUND_SCHEDULE_FROM });
  return {
    slots, fundCode, from,
    batch: integer(env.FUND_SCHEDULE_BATCH, 10, 1, 30, '每批上限'),
    interval: integer(env.FUND_SCHEDULE_INTERVAL_MS, 5000, 5000, 60000, '请求间隔（毫秒）'),
    resume: integer(env.FUND_SCHEDULE_RESUME_RUN, 0, 1, Number.MAX_SAFE_INTEGER, '人工恢复的任务编号'),
  };
}

function readState(store) {
  const row = store.db.prepare("SELECT value FROM app_meta WHERE key='post-schedule'").get();
  return row ? JSON.parse(row.value) : { slot: '', runId: 0 };
}

// 发生验证或限流后跨时段、跨重启保持暂停。人工恢复只对该次异常生效。
function blockedRun(store, config, state) {
  const stopped = store.db.prepare(`SELECT id FROM sync_runs
    WHERE (id=? AND status IN ('cancelled','failed','interrupted','paused'))
       OR (id>? AND status='paused') ORDER BY id DESC LIMIT 1`).get(state.runId, state.runId);
  return stopped && stopped.id !== config.resume ? stopped.id : null;
}

function selectFunds(store, mode, config) {
  const cursor = store.db.prepare('SELECT value FROM app_meta WHERE key=?').get('schedule-cursor:' + mode)?.value || '';
  return store.db.prepare(`SELECT f.code, f.name FROM funds f LEFT JOIN crawl_checkpoints c ON c.fund_code=f.code
    WHERE f.eligible=1 AND (?='' OR f.code=?) AND (? <> 'backfill' OR coalesce(c.backfill_complete,0)=0)
    ORDER BY f.code<=?, f.code LIMIT ?`).all(config.fundCode, config.fundCode, mode, cursor, config.batch);
}

export async function runDue(store, config, clock = Date.now) {
  if (!config || commentSource() === 'unconfigured' || getActiveSync()) return;
  const now = clock();
  const slot = time.format(now);
  const mode = config.slots.get(slot.slice(-5));
  if (!mode) return;

  // 先用同一事务领取时段和任务号，再发请求。其他进程不能重复领取。
  const job = store.transaction(() => {
    const saved = readState(store);
    if (slot <= saved.slot || store.getActiveRun() || blockedRun(store, config, saved)) return;
    const funds = mode === 'repair' ? undefined : selectFunds(store, mode, config);
    if (funds?.length === 0) return;
    const options = normalizeConfig({
      mode, fundCode: config.fundCode, maxPages: 1, maxFunds: config.batch,
      maxPosts: config.batch, fetchDetails: mode === 'repair', from: mode === 'repair' ? config.from : undefined,
    });
    const runId = store.createRun(mode, config.fundCode || 'all', { ...options, slot });
    store.db.prepare(`INSERT INTO app_meta(key,value) VALUES('post-schedule',?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(JSON.stringify({ slot, runId }));
    return { options, runId, funds };
  });
  if (!job) return;

  const { runId, options, funds } = job;
  const deadline = now - now % 60000 + 15 * 60000;
  const run = await executeSync(store, runId, options, {
    runId, scheduled: true, funds, interval: config.interval,
    checkWindow() {
      if (clock() >= deadline) {
        throw Object.assign(new Error('定时窗口已结束，未处理的项目留待下一批。'), { windowExpired: true });
      }
    },
  });
  if (funds && !config.fundCode && run.processed_funds) {
    store.db.prepare(`INSERT INTO app_meta(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run('schedule-cursor:' + mode, funds[run.processed_funds - 1].code);
  }
  return run;
}

export function startScheduler(store) {
  const config = readSchedule();
  if (!config) return;
  if (commentSource() === 'unconfigured') throw new Error('未配置获授权的评论数据源。');
  const plan = [...config.slots].sort().map(([at, mode]) => at + ' ' + labels[mode]).join('、');
  let stopped = false;
  const describe = () => {
    if (stopped) return '定时采集异常停止，请检查服务端日志。';
    const id = blockedRun(store, config, readState(store));
    if (id) return '定时采集已暂停，请核查任务 #' + id + '。';
    return '北京时间 ' + plan + ' · ' + (config.fundCode || '入选基金') + ' · 每批最多 ' + config.batch + ' 项'
      + (config.from ? ' · 补采 ' + config.from + ' 起的正文' : '');
  };
  let pending;
  const tick = () => {
    if (pending) return;
    pending = runDue(store, config).then(run => {
      if (run) console.log('[定时采集] #' + run.id, run.status, run.message);
    }).catch(error => {
      stopped = true;
      clearInterval(timer);
      console.error('[定时采集] 已停止', error.message);
    }).finally(() => { pending = null; });
  };
  const timer = setInterval(tick, 15000);
  timer.unref();
  tick();
  return { describe, stop() { clearInterval(timer); return pending; } };
}
