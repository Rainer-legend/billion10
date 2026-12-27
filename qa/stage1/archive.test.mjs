import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ArchiveStore } from '../../server/db.mjs';
import { executeSync, refreshPostDetail, startSync } from '../../server/sync.mjs';

const code = '000198';
const second = '510300';
const profile = (FCODE, ENDNAV = '1000000000.01', FEGMRQ = '2025-09-30') =>
  ({ FCODE, SHORTNAME: '测试基金 ' + FCODE, ENDNAV, FEGMRQ });
const item = (post_id, post_comment_count = 0) =>
  ({ post_id, post_comment_count, post_title: '列表标题', stockbar_code: 'of' + code, post_publish_time: '2025-10-07 07:30:00' });
const detail = (postId, replyCount = 0, replies = []) => ({ postId, title: '真实标题', content: '测试正文', replyCount, replies });
const reply = replyId => ({ replyId, content: '测试回复' });
const verify = '<html><head><title>身份核实</title></head><body>请完成验证</body></html>';
const html = (count, ids) => '<div id="zwconttbt">测试主题</div><div id="zwconbody">测试正文</div><span class="comment_num">' + count +
  '</span>' + ids.map(id => '<div class="zwli" data-huifuid="' + id + '"><div class="zwlitext">回复</div></div>').join('');

async function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'billion10-test-'));
  for (const name of ['lists','details']) mkdirSync(path.join(root, name));
  const save = (name, data) => writeFileSync(path.join(root, name + '.json'), JSON.stringify(data));
  const store = new ArchiveStore(path.join(root, 'test.sqlite'));
  const run = (mode, opts = {}) => {
    const config = { mode, ...opts };
    const id = store.createRun(mode, opts.fundCode || 'all', config);
    return executeSync(store, id, config);
  };
  process.env.FUND_DB_GIT_SYNC = '0';
  process.env.FUND_SOURCE_DIR = root;
  delete process.env.FUND_GUBA_AUTHORIZED;
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('禁止访问实际网络'); });
  const online = responses => {
    delete process.env.FUND_SOURCE_DIR;
    process.env.FUND_GUBA_AUTHORIZED = '1';
    fetch.mock.mockImplementation(async () => {
      const next = responses.shift();
      if (!next) return new Response('no fixture', { status: 403 });
      return next instanceof Response ? next : new Response(next);
    });
  };
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  save('funds', [profile(code), profile(second)]);
  assert.equal((await run('funds')).status, 'completed');
  const list = (items, total = items.length, page = 1, fund = code) => save('lists/' + fund + '-' + page, { items, total });
  return { run, store, list, save, online, fetch };
}

test('月均发帖区分同月不同年份，忽略空月、规则帖和无效日期，缺数据时排在最后', async t => {
  const { store, list, run } = await fixture(t);
  list([
    item(1, 12), item(2),
    { ...item(3), post_publish_time: '2024-10-01 00:00:00' },
    { ...item(4), stockbar_code: 'jjdt', post_title: '天天基金社区管理规则', post_publish_time: '2025-08-01 12:00:00' },
    { ...item(5), post_publish_time: '' },
  ]);
  await run('latest', { fundCode: code, fetchDetails: false });
  const monthly = order => store.listFunds({ sort: 'monthly', order }).items;
  const [first, empty] = monthly('asc');
  assert.equal(first.post_count, 5);
  assert.equal(first.monthly_posts, 1.5);
  assert.equal(empty.monthly_posts, null);
  list([item(6)], 1, 1, second);
  await run('latest', { fundCode: second, fetchDetails: false });
  assert.deepEqual(monthly('asc').map(f => f.code), [second, code]);
  assert.deepEqual(monthly('desc').map(f => f.code), [code, second]);
});

test('近一年收益按份额和净值日同步，区分零值、缺失和今年以来，排序时缺失置底', async t => {
  const { store, run, save, online } = await fixture(t);
  const funds = [code, second, '123456', '654321'];
  save('funds', funds.map((id, i) => ({
    ...profile(id), FSRQ: '2025-10-10', SYL_1N: ['-10.63','0.00','--','2.10'][i], SYL_JN: '9.99',
  })));
  await run('funds');
  const annual = order => store.listFunds({ sort: 'annual', order }).items.map(f => f.return_1y);
  assert.deepEqual(annual('asc'), [-10.63, 0, 2.1, null]);
  assert.deepEqual(annual('desc'), [2.1, 0, -10.63, null]);
  const rank = JSON.stringify({ Success: true, TotalCount: 2, Datas: [
    { ...profile(code), FSRQ: '2025-10-09', SYL_1N: '15.55' },
    { ...profile(second), FSRQ: '2025-10-11', SYL_1N: '+3.02' },
  ] });
  online([rank,rank]);
  await run('funds', { profileLimit: 0 });
  assert.deepEqual(annual('desc'), [3.02, 2.1, -10.63, null]);
  assert.equal(store.listFunds({ query: second }).items[0].return_1y_date, '2025-10-11');
});

test('排行从两端取齐代码，缺页时不以部分结果更新收益率', async t => {
  const { store, run, online, fetch } = await fixture(t);
  const rows = Array.from({ length: 53 }, (_, i) => ({
    ...profile(String(100000 + i)), FSRQ: '2025-10-10', SYL_1N: String(i),
  }));
  const page = Datas => JSON.stringify({ Success: true, TotalCount: rows.length, Datas });
  online([page(rows.slice(0, 30)), page(rows.slice(-30).reverse())]);
  assert.equal((await run('funds', { profileLimit: 0 })).status, 'completed');
  assert.equal(store.listFunds({ sort: 'annual' }).items[0].return_1y, 52);
  assert.equal(new URL(fetch.mock.calls[1].arguments[0]).searchParams.get('Sort'), 'asc');
  online([page([{ ...rows[0], SYL_1N: '90' }]), page([]), page([])]);
  assert.equal((await run('funds', { profileLimit: 0 })).status, 'failed');
  assert.equal(store.listFunds({ sort: 'annual' }).items[0].return_1y, 52);
});

test('缺少授权源时不建任务、不请求外网，且不能以无效代码扩大补采范围', async t => {
  const { store, fetch } = await fixture(t);
  delete process.env.FUND_SOURCE_DIR;
  assert.throws(() => startSync(store, {mode:'repair'}), /授权/);
  assert.throws(() => startSync(store, {mode:'repair',fundCode:'123'}), /六位/);
  assert.equal(store.listRuns().length,1);
  assert.equal(fetch.mock.callCount(),0);
});

test('总额等于 10 亿排除，过期、缺失、错误的档案不会覆盖现有数据', async t => {
  const { store, run, save } = await fixture(t);
  save('funds',[profile('222222','1000000000'), profile(code,'2000000000','2025-02-30'),profile(second,'1500000000','2025-06-30'),profile('123456','--')]);
  const result = await run('funds');
  assert.equal(result.status,'partial');
  assert.equal(result.error_count,3);
  assert.deepEqual(store.listFunds().items.map(f=>f.code),[code,second]);
  assert.equal(store.getFund(code).scale_yuan,1000000000.01);
  assert.equal(store.getFund(second).scale_report_date,'2025-09-30');
});

test('排行之外的代码表补漏，规模低于门槛的旧基金退出名单但保留档案', async t => {
  const { store, run, online } = await fixture(t);
  const rank = JSON.stringify({Success:true, Datas:[{FCODE:'123456',ENDNAV:'2000000000'}], TotalCount:1});
  online([rank,rank,'var r = [["555555","abc","ETF"],["000198","def","货币"]];',
    ...[profile('123456'),profile('555555'),profile(code,'900000000','2025-12-31')].map(Datas=>JSON.stringify({ErrCode:0,Datas}))]);
  store.db.prepare('UPDATE funds SET profile_synced_at=NULL WHERE code=?').run(code);
  const result = await run('funds');
  assert.equal(result.status,'completed');
  assert.equal(store.getFund('555555').eligible,1);
  assert.equal(store.getFund(code).eligible,0);
  assert.equal(store.listFunds().total,3);
});

test('HTTP 200 验证页暂停采集，不覆盖旧标题正文或推进历史断点', async t => {
  const { store, run, save, list, online, fetch } = await fixture(t);
  list([item(1)]);
  save('details/1',detail(1));
  await run('latest',{fundCode:code});
  const before = store.getPost(1);
  online([JSON.stringify({rc:1,count:2,re:[item(1),item(2)]}),verify]);
  const result = await run('backfill',{fundCode:code});
  assert.equal(result.status,'paused');
  assert.equal(result.error_count,1);
  assert.equal(store.getFund(code).next_page,1);
  assert.equal(store.getPost(1).title,before.title);
  assert.equal(store.getPost(1).content,before.content);
  assert.equal(store.getPost(1).detail_fetched_at,before.detail_fetched_at);
  assert.equal(store.getPost(2).detail_fetched_at,null);
  assert.equal(fetch.mock.callCount(),2);
});

test('列表遇到验证页、限流或意外空页不能当成到达历史末页', async t => {
  const { store, run, online } = await fixture(t);
  online([verify,new Response('', {status:429}),JSON.stringify({rc:1,count:100,re:[]})]);
  for (const status of ['paused','paused','partial']) {
    const result = await run('backfill',{fundCode:code});
    assert.equal(result.status,status);
    assert.equal(store.getFund(code).backfill_complete,0);
    assert.equal(store.getFund(code).next_page,1);
  }
});

test('原帖标记大量回复时，单条更新只请求首页，既不保存回复也不重复补采', async t => {
  const { store, run, online, list, fetch } = await fixture(t);
  list([item(5,310)]);
  await run('latest',{fundCode:code,fetchDetails:false});
  const first = html(310,Array.from({length:30},(_,i)=>i+1));
  online([first,verify]);
  const refreshed = await refreshPostDetail(store,5);
  assert.equal(refreshed.complete,true);
  assert.equal(refreshed.newReplies,0);
  assert.equal(store.getPost(5).quality,'ready');
  assert.equal(store.getPost(5).content,'测试正文');
  assert.equal(store.getPost(5).reply_count,310);
  assert.equal(store.getPost(5).replyTotal,0);
  assert.equal(store.listPosts({content:'repair'}).total,0);
  assert.equal((await run('repair')).processed_funds,0);
  assert.equal(store.overview().quality.toRepair,0);
  assert.equal(fetch.mock.callCount(),1);
});

test('历史验证页不计正文，跨基金补采只处理一次，不移动列表断点、不覆盖有效主题', async t => {
  const { store, run, save, list, fetch } = await fixture(t);
  list([item(1),item(2),item(3,1),item(4)]);
  list([item(3,1),item(7)],2,1,second);
  await run('backfill',{maxPages:1,fetchDetails:false});
  store.db.exec("UPDATE posts SET detail_fetched_at='2020-01-01' WHERE post_id!=7; UPDATE posts SET title='身份核实' WHERE post_id=3; UPDATE posts SET content='保留原文' WHERE post_id=1;");
  assert.equal(store.getFund(code).next_page,2);
  assert.equal(store.overview().detailedPosts,1);
  assert.equal(store.listPosts({content:'empty'}).total,2);
  assert.equal(store.listPosts({content:'blocked'}).total,1);
  assert.equal(store.listPosts({content:'pending'}).total,1);
  assert.equal(store.listPosts({content:'repair'}).total,4);
  assert.equal(store.repairCandidates('',50).length,4);
  save('details/3',detail(3,1,[reply(99)]));
  save('details/2',detail(2));
  save('details/4',detail(4));
  assert.equal((await run('repair',{fundCode:code,maxPosts:1})).processed_funds,1);
  assert.equal((await run('repair',{fundCode:code})).processed_funds,2);
  assert.equal(store.getPost(1).content,'保留原文');
  assert.equal(store.getFund(second).quality.toRepair,1);
  assert.equal(store.getFund(code).quality.toRepair,0);
  assert.equal(store.getFund(code).next_page,2);
  assert.equal(store.getPost(3).content,'测试正文');
  assert.equal(store.getPost(3).replyTotal,0);
  assert.equal((await run('repair')).status,'partial');
  assert.equal(fetch.mock.callCount(),0);
});

test('详情被删除、缺失或内容为空时，已有正文与回复不变', async t => {
  const { store, run, save, list, online } = await fixture(t);
  list([item(11,1)]);
  save('details/11',detail(11,1,[reply(9)]));
  await run('latest',{fundCode:code});
  store.db.exec("INSERT INTO replies(reply_id,post_id,content,source_url,fetched_at) VALUES (9,11,'历史回复','test','2025-01-01')");
  const before=store.getPost(11);
  online(['<title>页面已删除</title>', '<div id="zwconbody"> </div>', '<title>身份核实</title><div id="zwconbody">请先登录</div>']);
  for (let i=0;i<3;i++) {
    await assert.rejects(refreshPostDetail(store,11));
    assert.deepEqual(store.getPost(11),before);
  }
});

test('分批续传遇到重复页会暂停，纠正后能继续，列表末页和正文补齐分别统计', async t => {
  const { store, run, list } = await fixture(t);
  const batch = {fundCode:code,maxPages:1,fetchDetails:false};
  list([item(1),item(2)],3,1);
  list([item(2),item(1)],3,2);
  assert.equal((await run('backfill',batch)).status,'completed');
  assert.equal((await run('backfill',batch)).status,'paused');
  assert.equal(store.getFund(code).next_page,2);
  list([item(3)],3,2);
  list([],3,3);
  assert.equal((await run('backfill',{...batch,maxPages:2})).status,'completed');
  assert.equal(store.getFund(code).backfill_complete,1);
  assert.equal(store.getFund(code).quality.toRepair,3);
});

test('离线详情不要求回复字段，附带的回复不会覆盖已有记录或写入新记录', async t => {
  const { store, run, list, save } = await fixture(t);
  list([item(1,1),item(2,3),{ post_id: 3, post_title: '无回复数的列表条目' }]);
  await run('latest',{fundCode:code,fetchDetails:false});
  store.db.exec("INSERT INTO replies(reply_id,post_id,content,source_url,fetched_at) VALUES (11,1,'历史原文','test','2025-01-01')");
  const before = store.db.prepare('SELECT * FROM replies').all();
  save('details/1',detail(1,1,[reply(11)]));
  save('details/2',detail(2,3,[reply(11),reply(12),reply(13)]));
  save('details/3',{postId:3,title:'简版',content:'仅原帖'});
  const result=await run('repair',{fundCode:code});
  assert.equal(result.status,'completed');
  assert.equal(result.processed_funds,3);
  assert.equal(result.new_replies,0);
  assert.equal(store.getPost(2).content,'测试正文');
  assert.equal(store.getPost(3).content,'仅原帖');
  assert.deepEqual(store.db.prepare('SELECT * FROM replies').all(),before);
  assert.equal(store.getFund(code).quality.toRepair,0);
});

test('短帖或财富号帖子从内嵌 post_article 提取标题正文，无正文单帖不暂停整批补采', async t => {
  const { store, run, list, online } = await fixture(t);
  list([item(21), item(22), item(23)]);
  await run('latest', { fundCode: code, fetchDetails: false });
  const embedded = (id, title, content) => '<html><head><title>' + title + '</title></head><body><script>var post_article=' +
    JSON.stringify({ post_id: id, post_title: title, post_content: content }) + ';</script></body></html>';
  online([
    embedded(23, '短帖标题', '<p>第一段</p><p>第二段<br/>换行</p>'),
    '<title>页面已删除</title>',
    '<div id="zwconttbt">普通标题<span class="zwtitlepdf">查看PDF原文</span></div><div id="zwconbody">普通正文</div>',
  ]);
  const result = await run('repair');
  assert.equal(result.status, 'partial');
  assert.equal(result.processed_funds, 3);
  assert.equal(store.getPost(23).quality, 'ready');
  assert.equal(store.getPost(23).title, '短帖标题');
  assert.equal(store.getPost(23).content, '第一段\n第二段\n换行');
  assert.equal(store.getPost(22).content, '');
  assert.equal(store.getPost(21).title, '普通标题');
  assert.equal(store.getPost(21).content, '普通正文');
});

test('按发布日期复用原帖链接，跳过已有正文和早期帖子，只发起一次详情请求', async t => {
  const { store, run, list, online, fetch, save } = await fixture(t);
  list([
    { ...item(1), post_publish_time:'2026-11-30 23:59:59' },
    { ...item(2,99), post_publish_time:'2026-12-01 00:00:00' },
    { ...item(3), post_publish_time:'2026-12-02 01:00:00' },
  ]);
  await run('latest', {fundCode:code,fetchDetails:false});
  save('details/3',detail(3));
  await refreshPostDetail(store,3);
  const before = store.getPost(3);
  store.db.exec("UPDATE posts SET title='身份核实' WHERE post_id=2");
  online([html(99,[12,13])]);
  assert.throws(() => startSync(store, {mode:'repair',from:'2026-02-30'}), /起始日/);
  assert.throws(() => startSync(store, {mode:'latest',from:'2026-12-01'}), /起始日/);
  const result = await run('repair',{from:'2026-12-01'});
  assert.equal(result.processed_funds, 1);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(fetch.mock.calls[0].arguments[0],store.getPost(2).source_url);
  assert.equal(store.getPost(1).content,'');
  assert.equal(store.getPost(2).content,'测试正文');
  assert.equal(store.getPost(2).replyTotal,0);
  assert.deepEqual(store.getPost(3),before);
  assert.equal((await run('repair',{from:'2026-12-01'})).processed_funds,0);
  assert.equal(fetch.mock.callCount(),1);
});
