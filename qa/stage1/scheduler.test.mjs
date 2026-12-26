import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ArchiveStore } from '../../server/db.mjs';
import { readSchedule, runDue, startScheduler } from '../../server/scheduler.mjs';
import { refreshPostDetail } from '../../server/sync.mjs';

const at = local => () => Date.parse('2026-12-' + local + ':00+08:00');
const plan = (options = {}) => readSchedule({
  FUND_SCHEDULE: '08:30=latest,12:30=repair,18:30=backfill,21:30=repair',
  FUND_SCHEDULE_BATCH: '1', FUND_SCHEDULE_FROM: '2026-12-01', ...options,
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'billion10-slots-'));
  const store = new ArchiveStore(join(root, 'test.sqlite'));
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('禁止访问实际网络'); });
  process.env.FUND_SOURCE_DIR = root;
  process.env.FUND_DB_GIT_SYNC = '0';
  delete process.env.FUND_GUBA_AUTHORIZED;
  delete process.env.FUND_SCHEDULE;
  mkdirSync(join(root, 'lists'));
  mkdirSync(join(root, 'details'));
  const insert = store.db.prepare('INSERT INTO funds(code,name,scale_yuan,source_url,rank_synced_at,eligible) VALUES(?,?,?, ?,?,?)');
  for (const code of ['000001', '110022', '510300']) {
    insert.run(code, code, 2e9, 'test', '2026-12-01', Number(code !== '000001'));
  }
  const write = (file, data) => writeFileSync(join(root, file + '.json'), JSON.stringify(data));
  const list = (code, ids, page = 1) => write('lists/' + code + '-' + page, {
    total: ids.length, items: ids.map(post_id => ({
      post_id, post_title: '原帖' + post_id, post_comment_count: 900,
      post_publish_time: post_id === 99 ? '2026-11-30 23:59:59' : '2026-12-01 00:00:00',
    })),
  });
  return { store, root, list, write, fetch };
}

test('默认关闭，未配置来源、无效时段及越界的参数均不会触发采集', async t => {
  const { store, fetch } = fixture(t);
  assert.equal(startScheduler(store), undefined);
  delete process.env.FUND_SOURCE_DIR;
  process.env.FUND_SCHEDULE = '12:30=repair';
  assert.throws(() => startScheduler(store), /授权/);
  for (const options of [
    { FUND_SCHEDULE: '12:30=latest' }, { FUND_SCHEDULE: '24:00=repair' },
    { FUND_SCHEDULE: '12:30=repair,12:30=repair' }, { FUND_SCHEDULE_FUND: '' },
    { FUND_SCHEDULE_BATCH: '31' }, { FUND_SCHEDULE_INTERVAL_MS: '10' }, { FUND_SCHEDULE_FROM: '2026-02-30' },
  ]) assert.throws(() => plan(options));
  assert.equal(await runDue(store, plan(), at('26T08:30')), undefined);
  assert.equal(store.listRuns().length, 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('北京时间分批轮转，无补跑或重复领任务，按起始日补原帖，保留独立历史断点', async t => {
  const { store, list, write, fetch } = fixture(t);
  const config = plan();
  const due = local => runDue(store, config, at(local));
  list('110022', [1, 2, 99]);
  list('510300', [2, 3]);
  write('details/2', {postId:2, title:'有效标题', content:'原帖二', replies:[{ replyId:777, content:'不可写入' }]});
  write('details/1', {postId:1, title:'标题', content:'原帖一'});
  assert.equal(await due('26T08:29'), undefined);
  const two = await Promise.all([due('26T08:30'), due('26T08:30')]);
  assert.equal(two.filter(Boolean).length, 1);
  assert.equal(two[0].new_posts, 3);
  assert.equal(store.getPost(2).content, '');
  assert.equal(await due('26T08:30'), undefined);
  assert.equal(await due('26T12:31'), undefined);
  assert.equal((await due('26T12:30')).processed_funds, 1);
  assert.equal(store.getPost(2).content, '原帖二');
  assert.equal(store.getPost(1).content, '');
  assert.equal(store.getPost(99).content, '');
  assert.equal(store.getPost(2).replyTotal, 0);
  assert.equal((await due('26T18:30')).status, 'completed');
  assert.equal(store.getFund('110022').next_page, 2);
  assert.equal((await due('26T21:30')).processed_funds, 1);
  assert.equal(store.getPost(1).content, '原帖一');
  assert.equal((await due('27T08:30')).new_posts, 1);
  assert.equal(store.getFund('510300').post_count, 2);
  assert.equal(store.getFund('110022').next_page, 2);
  assert.equal(store.getFund('000001').post_count, 0);
  assert.equal((await due('27T12:30')).status, 'partial');
  assert.equal(store.getPost(2).content, '原帖二');
  assert.equal(fetch.mock.callCount(), 0);
});

test('身份核实后跨重启和跨天暂停，只接受对应任务的人工恢复', async t => {
  const { store, list, write } = fixture(t);
  const config = plan({ FUND_SCHEDULE_FUND:'110022', FUND_SCHEDULE_BATCH:'10' });
  list('110022', [1,2]);
  write('details/2', { postId:2, title:'身份核实', content:'验证' });
  write('details/1', { postId:1, title:'正常', content:'正文' });
  await runDue(store, config, at('26T08:30'));
  const blocked = await runDue(store, config, at('26T12:30'));
  assert.equal(blocked.status,'paused');
  assert.equal(store.getPost(1).content,'');
  assert.equal(store.getPost(2).title,'原帖2');
  const again = new ArchiveStore(store.databasePath);
  try {
    assert.equal(await runDue(again, config, at('26T21:30')), undefined);
    assert.equal(await runDue(again, { ...config, resume:blocked.id+1 }, at('27T08:30')), undefined);
    write('details/2', { postId:2, title:'正常', content:'正文二' });
    const resumed = await runDue(again, { ...config, resume:blocked.id }, at('27T12:30'));
    assert.equal(resumed.status,'completed');
    assert.equal(again.getFund('110022').quality.toRepair,0);
  } finally { again.close(); }
});

test('与手动任务互斥，停止时不写入正在读取的正文，后续计划保持暂停', async t => {
  const { store, list, write } = fixture(t);
  const config = plan();
  list('110022', [1]);
  write('details/1', { postId:1, title:'标题', content:'正文' });
  const id = store.createRun('latest','all',{});
  assert.equal(await runDue(store, config, at('26T08:30')), undefined);
  assert.throws(() => store.createRun('latest','all',{}), /已有采集/);
  store.updateRun(id, {status:'completed'});
  await runDue(store, config, at('26T08:30'));
  const job = runDue(store, config, at('26T12:30'));
  store.requestCancel(store.getActiveRun().id);
  assert.equal((await job).status,'cancelled');
  assert.equal(store.getPost(1).content,'');
  assert.equal(await runDue(store, config, at('26T21:30')), undefined);
});

test('机器休眠错过窗口后不发新请求，后续时段可以正常补齐', async t => {
  const { store, list, write, root, fetch } = fixture(t);
  const config = plan();
  list('110022', [1]);
  await runDue(store, config, at('26T08:30'));
  delete process.env.FUND_SOURCE_DIR;
  process.env.FUND_GUBA_AUTHORIZED = '1';
  let calls = 0;
  const expired = await runDue(store, config, () => calls++ === 0 ? at('26T12:30')() : at('26T12:46')());
  assert.equal(expired.status, 'partial');
  assert.equal(fetch.mock.callCount(), 0);
  process.env.FUND_SOURCE_DIR = root;
  write('details/1', {postId:1, title:'正文', content:'稍后补齐'});
  assert.equal((await runDue(store, config, at('26T21:30'))).status, 'completed');
  assert.equal(store.getPost(1).content, '稍后补齐');
});

test('单帖手动刷新遭拒绝后也暂停定时任务', async t => {
  const { store, list, fetch } = fixture(t);
  const config = plan();
  list('110022', [1]);
  await runDue(store, config, at('26T08:30'));
  delete process.env.FUND_SOURCE_DIR;
  process.env.FUND_GUBA_AUTHORIZED = '1';
  fetch.mock.mockImplementation(async () => new Response('', {status:403}));
  await assert.rejects(refreshPostDetail(store, 1), /403/);
  assert.equal(store.listRuns()[0].status, 'paused');
  assert.equal(await runDue(store, config, at('26T21:30')), undefined);
  assert.equal(fetch.mock.callCount(), 1);
});

test('模拟源站限流时只请求一次，不跟随跳转，不跨时段重试', async t => {
  const { store, list, fetch } = fixture(t);
  const config = plan({ FUND_SCHEDULE_BATCH:'10', FUND_SCHEDULE_FUND:'110022' });
  list('110022', [1, 2]);
  await runDue(store, config, at('26T08:30'));
  delete process.env.FUND_SOURCE_DIR;
  process.env.FUND_GUBA_AUTHORIZED = '1';
  fetch.mock.mockImplementation(async () => new Response('', {status:429}));
  const blocked = await runDue(store, config, at('26T12:30'));
  assert.equal(blocked.status, 'paused');
  assert.equal(blocked.processed_funds, 0);
  assert.equal(await runDue(store, config, at('26T21:30')), undefined);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].redirect, 'manual');
  assert.equal(store.getFund('110022').quality.toRepair, 2);
});
