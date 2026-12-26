import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { defaultPath, qualityCounts, repliesSql } from '../server/db.mjs';

const sample = JSON.parse(readFileSync(new URL('../qa/stage1/funds.json', import.meta.url), 'utf8'));
const database = process.env.FUND_DB_PATH || defaultPath;
const db = new DatabaseSync(database, { readOnly: true });
try {
  db.exec('PRAGMA query_only=ON; BEGIN');
  const totals = db.prepare(`
    SELECT (SELECT count(*) FROM funds WHERE eligible=1) AS funds,
      (SELECT count(*) FROM funds WHERE eligible=1 AND (date(scale_report_date) IS NULL OR date(scale_report_date)<>scale_report_date)) AS missingReportDates,
      (SELECT count(*) FROM posts) AS posts, (SELECT count(*) FROM replies) AS replies,
      (SELECT count(*) FROM crawl_checkpoints WHERE backfill_complete=1) AS endedLists
  `).get();
  const quality = qualityCounts(db);
  const rows = sample.map(p => {
    const f = db.prepare(`SELECT f.*, c.remote_count, c.backfill_complete FROM funds f
      LEFT JOIN crawl_checkpoints c ON c.fund_code=f.code WHERE f.code=?`).get(p.FCODE);
    const counts = qualityCounts(db, p.FCODE);
    const posts = db.prepare(`SELECT count(*) AS topics,coalesce(sum(p.reply_count),0) AS expectedReplies,
      coalesce(sum(${repliesSql}),0) AS savedReplies FROM posts p
      JOIN fund_posts fp ON fp.post_id=p.post_id WHERE fp.fund_code=?`).get(p.FCODE);
    const profile = !f ? '未收录' : !f.eligible ? '已退出' : !f.scale_report_date ? '缺报告期'
      : f.scale_report_date !== p.FEGMRQ ? '报告期不同' : f.scale_yuan !== Number(p.ENDNAV) ? '规模不同' : '一致';
    return {
      code: p.FCODE, name: p.SHORTNAME, date: p.FEGMRQ, scale: p.ENDNAV, profile,
      listTotal: f?.remote_count ?? null, ...posts, nonempty: counts.ready,
      ...counts, listEnded: Boolean(f?.backfill_complete),
      status: !f ? '名单缺失' : f.remote_count == null ? '无列表快照'
        : !f.backfill_complete || posts.topics !== f.remote_count ? '列表待核'
          : counts.toRepair ? '详情待补' : '本地数量相符，未验证源站全量',
    };
  });
  const result = { database, totals, quality, rows };
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    console.log('数据库', database);
    console.log('全库', totals);
    console.log('主题质量', quality);
    console.table(rows.map(r => ({
      代码: r.code, 基金: r.name, 档案: r.profile, 列表标记: r.listTotal ?? '—', 本地主题: r.topics,
      正文非空: r.nonempty, 验证页: r.blocked, 待补采: r.toRepair, 回复实存: r.savedReplies, 回复标记: r.expectedReplies, 核验: r.status,
    })));
    console.log('比较基准为 2026-09-30 基金档案。列表和回复标记取自本地快照，跨基金主题可能重复。');
  }
} finally { db.close(); }
