import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Database,
  ExternalLink,
  FileText,
  History,
  Layers3,
  MessageSquareText,
  Play,
  RefreshCw,
  Search,
  Square,
  X,
} from 'lucide-react';
import {
  api,
  type Fund,
  type Overview,
  type Page,
  type Post,
  type PostDetail,
  type SyncRun,
} from './lib/api';
import './App.css';

type View = 'comments' | 'funds' | 'runs';
type DetailKind = 'post' | 'fund' | null;
interface PostParams { query: string; fund: string; from: string; to: string; sort: string; content: string; page: number; pageSize: number; }
interface FundParams { query: string; sort: string; order: string; page: number; pageSize: number; }
interface SyncForm { mode: 'latest' | 'backfill' | 'funds'; scope: 'all' | 'current'; maxPages: number; fetchDetails: boolean; refreshFunds: boolean; }

const emptyPosts: Page<Post> = { items: [], total: 0, page: 1, pageSize: 30 };
const emptyFunds: Page<Fund> = { items: [], total: 0, page: 1, pageSize: 30 };
const initialPostParams: PostParams = { query: '', fund: '', from: '', to: '', sort: 'newest', content: 'all', page: 1, pageSize: 30 };
const initialFundParams: FundParams = { query: '', sort: 'scale', order: 'desc', page: 1, pageSize: 30 };

export default function App() {
  const [view, setView] = useState<View>('comments');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [posts, setPosts] = useState<Page<Post>>(emptyPosts);
  const [funds, setFunds] = useState<Page<Fund>>(emptyFunds);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [postParams, setPostParams] = useState<PostParams>(initialPostParams);
  const [fundParams, setFundParams] = useState<FundParams>(initialFundParams);
  const [draft, setDraft] = useState(initialPostParams);
  const [fundDraft, setFundDraft] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [detailKind, setDetailKind] = useState<DetailKind>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedPostId, setSelectedPostId] = useState<number | null>(null);
  const [postDetail, setPostDetail] = useState<PostDetail | null>(null);
  const [selectedFund, setSelectedFund] = useState<Fund | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [refreshingPost, setRefreshingPost] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncForm, setSyncForm] = useState<SyncForm>({ mode: 'latest', scope: 'all', maxPages: 3, fetchDetails: true, refreshFunds: false });
  const [syncSubmitting, setSyncSubmitting] = useState(false);
  const [toast, setToast] = useState('');
  const wasRunning = useRef(false);

  const activeRun = overview?.activeRun;
  const activeRunId = activeRun?.id;
  const activeFundCode = selectedFund?.code || postParams.fund;

  const loadOverview = useCallback(async () => {
    try { setOverview(await api<Overview>('/api/overview')); } catch (error) { setListError(errorMessage(error)); }
  }, []);

  const loadPosts = useCallback(async () => {
    setListLoading(true);
    setListError('');
    try { setPosts(await api<Page<Post>>(`/api/posts?${queryString(postParams)}`)); }
    catch (error) { setListError(errorMessage(error)); }
    finally { setListLoading(false); }
  }, [postParams]);

  const loadFunds = useCallback(async () => {
    setListLoading(true);
    setListError('');
    try { setFunds(await api<Page<Fund>>(`/api/funds?${queryString(fundParams)}`)); }
    catch (error) { setListError(errorMessage(error)); }
    finally { setListLoading(false); }
  }, [fundParams]);

  const loadRuns = useCallback(async () => {
    try { setRuns((await api<{ items: SyncRun[] }>('/api/runs?limit=30')).items); }
    catch (error) { setListError(errorMessage(error)); }
  }, []);

  useEffect(() => { loadOverview(); loadRuns(); }, [loadOverview, loadRuns]);
  useEffect(() => { loadPosts(); }, [loadPosts]);
  useEffect(() => { loadFunds(); }, [loadFunds]);

  useEffect(() => {
    const running = Boolean(activeRunId);
    if (!running) {
      if (wasRunning.current) {
        loadPosts(); loadFunds(); loadRuns();
      }
      wasRunning.current = false;
      return;
    }
    wasRunning.current = true;
    const timer = window.setInterval(async () => {
      await loadOverview();
      await loadRuns();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeRunId, loadOverview, loadPosts, loadFunds, loadRuns]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (syncOpen) setSyncOpen(false);
      else if (detailOpen) setDetailOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [syncOpen, detailOpen]);

  async function openPost(postId: number, replyPage = 1) {
    setSelectedPostId(postId);
    setDetailKind('post');
    setDetailOpen(true);
    setDetailLoading(true);
    try { setPostDetail(await api<PostDetail>(`/api/posts/${postId}?replyPage=${replyPage}`)); }
    catch (error) { setToast(errorMessage(error)); }
    finally { setDetailLoading(false); }
  }

  async function openFund(fund: Fund) {
    setDetailKind('fund');
    setDetailOpen(true);
    setDetailLoading(true);
    try { setSelectedFund(await api<Fund>(`/api/funds/${fund.code}`)); }
    catch { setSelectedFund(fund); }
    finally { setDetailLoading(false); }
  }

  function viewFundComments(code: string) {
    const next = { ...initialPostParams, fund: code };
    setDraft(next);
    setPostParams(next);
    setView('comments');
    setDetailOpen(false);
  }

  function openSync(mode: SyncForm['mode'] = 'latest', fundCode = activeFundCode) {
    setSyncForm({
      mode,
      scope: fundCode ? 'current' : 'all',
      maxPages: mode === 'backfill' ? 5 : 3,
      fetchDetails: true,
      refreshFunds: false,
    });
    setSyncOpen(true);
  }

  async function submitSync(event: React.FormEvent) {
    event.preventDefault();
    setSyncSubmitting(true);
    try {
      const body = {
        mode: syncForm.mode,
        fundCode: syncForm.mode !== 'funds' && syncForm.scope === 'current' ? activeFundCode : '',
        maxPages: syncForm.maxPages,
        fetchDetails: syncForm.fetchDetails,
        refreshFunds: syncForm.mode !== 'funds' && syncForm.refreshFunds,
        profileLimit: syncForm.mode === 'funds' ? 100000 : 0,
      };
      await api('/api/sync', { method: 'POST', body: JSON.stringify(body) });
      setSyncOpen(false);
      setToast('采集任务已开始，可继续浏览本地数据。');
      await loadOverview();
      await loadRuns();
    } catch (error) { setToast(errorMessage(error)); }
    finally { setSyncSubmitting(false); }
  }

  async function cancelRun(id: number) {
    try {
      await api(`/api/sync/${id}/cancel`, { method: 'POST' });
      setToast('已请求停止，当前网络请求完成后任务会安全结束。');
      await loadOverview();
    } catch (error) { setToast(errorMessage(error)); }
  }

  async function refreshCurrentPost() {
    if (!selectedPostId) return;
    setRefreshingPost(true);
    try {
      const result = await api<{ newReplies: number }>(`/api/posts/${selectedPostId}/refresh`, { method: 'POST' });
      await openPost(selectedPostId);
      await loadPosts();
      setToast(`正文与回复已更新，新增 ${result.newReplies} 条本地回复记录。`);
    } catch (error) { setToast(errorMessage(error)); }
    finally { setRefreshingPost(false); }
  }

  function applyPostFilters(event: React.FormEvent) {
    event.preventDefault();
    if (draft.fund && !/^\d{6}$/.test(draft.fund)) {
      setToast('基金代码应为 6 位数字。');
      return;
    }
    setPostParams({ ...draft, page: 1 });
  }

  function resetPostFilters() {
    setDraft(initialPostParams);
    setPostParams(initialPostParams);
    setSelectedFund(null);
  }

  const progress = activeRun?.total_funds ? Math.min(100, Math.round(activeRun.processed_funds / activeRun.total_funds * 100)) : 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <button className="brand" onClick={() => setView('comments')} aria-label="返回评论库">
          <span className="brand-mark">基金评论档案</span>
          <span className="brand-sub">FUND COMMENT ARCHIVE</span>
        </button>
        <nav className="main-nav" aria-label="主导航">
          <NavButton active={view === 'comments'} onClick={() => setView('comments')} icon={<MessageSquareText size={16} />}>评论库</NavButton>
          <NavButton active={view === 'funds'} onClick={() => setView('funds')} icon={<BookOpen size={16} />}>基金目录</NavButton>
          <NavButton active={view === 'runs'} onClick={() => { setView('runs'); loadRuns(); }} icon={<History size={16} />}>采集记录</NavButton>
        </nav>
        <button className="primary-action" onClick={() => openSync()} disabled={Boolean(activeRun)}>
          <RefreshCw size={16} />{activeRun ? '采集中' : '手动更新'}
        </button>
      </header>

      <section className="overview-strip" aria-label="本地数据库概览">
        <Stat label="符合条件的基金" value={formatInteger(overview?.funds)} note="最新规模严格大于 10 亿元" />
        <Stat label="本地主题记录" value={formatInteger(overview?.posts)} note={`${formatInteger(overview?.detailedPosts)} 条已抓正文`} />
        <Stat label="本地回复记录" value={formatInteger(overview?.replies)} note="去重追加，不覆盖历史" />
        <Stat label="最新源站发帖时间" value={shortDate(overview?.latestPostAt)} note={overview?.latestPostAt ? formatSourceTime(overview.latestPostAt) : '等待首次采集'} />
      </section>

      {activeRun && (
        <section className="active-run" aria-live="polite">
          <div className="active-run-copy">
            <span className="live-dot" aria-hidden="true" />
            <strong>{modeLabel(activeRun.mode)} · {activeRun.scope === 'all' ? '全部基金' : activeRun.scope}</strong>
            <span>{activeRun.message}</span>
          </div>
          <div className="run-progress"><span style={{ width: `${progress}%` }} /></div>
          <span className="run-count">{activeRun.processed_funds} / {activeRun.total_funds || '—'}</span>
          <button className="text-button danger" onClick={() => cancelRun(activeRun.id)}><Square size={14} />停止</button>
        </section>
      )}

      <main className={`workspace ${detailOpen ? 'has-detail' : ''}`}>
        <section className="archive-pane">
          {view === 'comments' && (
            <>
              <div className="section-heading">
                <div><h1>评论库</h1><p>检索已保存的主题、正文与回复；点击一行查看完整档案。</p></div>
                <span className="result-count">{formatInteger(posts.total)} 条结果</span>
              </div>
              <form className="filter-bar" onSubmit={applyPostFilters}>
                <label className="search-field">
                  <Search size={18} />
                  <input value={draft.query} onChange={(e) => setDraft({ ...draft, query: e.target.value })} placeholder="搜索标题、正文或作者" aria-label="搜索评论" />
                </label>
                <div className="filter-row">
                  <label>基金代码<input inputMode="numeric" maxLength={6} value={draft.fund} onChange={(e) => setDraft({ ...draft, fund: e.target.value.replace(/\D/g, '') })} placeholder="全部基金" /></label>
                  <label>开始日期<input type="date" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} /></label>
                  <label>结束日期<input type="date" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
                  <label>排序<select value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: e.target.value })}><option value="newest">最新发帖</option><option value="oldest">最早发帖</option><option value="replies">回复最多</option></select></label>
                  <label>正文状态<select value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })}><option value="all">全部记录</option><option value="ready">已抓正文</option><option value="pending">仅有列表</option></select></label>
                  <div className="filter-actions"><button className="filter-submit" type="submit">应用筛选</button><button className="text-button" type="button" onClick={resetPostFilters}>重置</button></div>
                </div>
              </form>
              {postParams.fund && <div className="active-filter"><span>正在筛选基金 {postParams.fund}</span><button onClick={() => { const next = { ...postParams, fund: '', page: 1 }; setDraft(next); setPostParams(next); }} aria-label="清除基金筛选"><X size={14} /></button></div>}
              {listError && <ErrorState message={listError} onRetry={loadPosts} />}
              {!listError && (
                <div className="post-list" aria-busy={listLoading}>
                  {posts.items.map((post) => (
                    <button key={post.post_id} className={`post-row ${selectedPostId === post.post_id ? 'selected' : ''}`} onClick={() => openPost(post.post_id)}>
                      <div className="post-date"><strong>{datePart(post.published_at)}</strong><span>{timePart(post.published_at)}</span></div>
                      <div className="post-main">
                        <div className="post-title-line"><h2>{post.title}</h2>{!post.detail_fetched_at && <span className="status-tag">仅列表</span>}</div>
                        <p>{makeExcerpt(post)}</p>
                        <div className="post-meta"><span>{post.author_name || '匿名用户'}</span><span>{post.source_bar_name || post.source_bar_code}</span><span>{formatInteger(post.reply_count)} 条回复</span><span>{formatInteger(post.read_count)} 次阅读</span></div>
                      </div>
                      <ChevronRight className="row-chevron" size={18} />
                    </button>
                  ))}
                  {!listLoading && !posts.items.length && <EmptyState title="没有匹配的评论" text={overview?.posts ? '试试放宽日期、正文状态或基金筛选。' : '数据库还没有评论。点击“手动更新”开始追加最新内容。'} action={!overview?.posts ? () => openSync() : undefined} />}
                  {listLoading && <LoadingState text="正在读取本地评论…" />}
                </div>
              )}
              <Pagination page={posts.page} pageSize={posts.pageSize} total={posts.total} onChange={(page) => setPostParams({ ...postParams, page })} />
            </>
          )}

          {view === 'funds' && (
            <>
              <div className="section-heading">
                <div><h1>基金目录</h1><p>单一份额代码按最新披露净资产筛选，A/C 等份额分别保留。</p></div>
                <span className="result-count">{formatInteger(funds.total)} 只基金</span>
              </div>
              <form className="fund-filter" onSubmit={(event) => { event.preventDefault(); setFundParams({ ...fundParams, query: fundDraft, page: 1 }); }}>
                <label className="search-field"><Search size={18} /><input value={fundDraft} onChange={(e) => setFundDraft(e.target.value)} placeholder="搜索基金代码、名称或公司" aria-label="搜索基金" /></label>
                <select aria-label="基金排序" value={`${fundParams.sort}_${fundParams.order}`} onChange={(e) => {
                  const [sort, order] = e.target.value.split('_');
                  setFundParams({ ...fundParams, sort, order, page: 1 });
                }}><option value="scale_desc">规模从大到小</option><option value="scale_asc">规模从小到大</option><option value="comments_desc">本地评论最多</option><option value="recent_desc">最近发帖</option><option value="name_asc">名称排序</option></select>
                <button className="filter-submit" type="submit">搜索</button>
              </form>
              {listError && <ErrorState message={listError} onRetry={loadFunds} />}
              <div className="fund-table-wrap">
                <table className="fund-table">
                  <thead><tr><th>基金</th><th>类型 / 公司</th><th className="numeric">最新规模</th><th className="numeric">本地主题</th><th>历史采集</th></tr></thead>
                  <tbody>{funds.items.map((fund) => (
                    <tr key={fund.code} className={selectedFund?.code === fund.code ? 'selected' : ''}>
                      <td><button className="fund-name" onClick={() => openFund(fund)}><strong>{fund.name}</strong><span>{fund.code}</span></button></td>
                      <td><span>{fund.fund_type || '档案待补'}</span><small>{fund.company || '—'}</small></td>
                      <td className="numeric"><strong>{formatScale(fund.scale_yuan)}</strong><small>{fund.scale_report_date || '报告期待补'}</small></td>
                      <td className="numeric">{formatInteger(fund.post_count)}</td>
                      <td><CrawlStatus fund={fund} /></td>
                    </tr>
                  ))}</tbody>
                </table>
                {!listLoading && !funds.items.length && <EmptyState title="没有匹配的基金" text="可清除搜索，或先运行“更新基金名单”。" />}
                {listLoading && <LoadingState text="正在读取基金目录…" />}
              </div>
              <Pagination page={funds.page} pageSize={funds.pageSize} total={funds.total} onChange={(page) => setFundParams({ ...fundParams, page })} />
            </>
          )}

          {view === 'runs' && (
            <>
              <div className="section-heading"><div><h1>采集记录</h1><p>每次任务都有范围、增量和错误记录；失败不会丢失断点。</p></div><button className="secondary-action" onClick={() => openSync()} disabled={Boolean(activeRun)}><Play size={15} />新建任务</button></div>
              <div className="run-list">
                {runs.map((run) => (
                  <article className="run-row" key={run.id}>
                    <div className="run-id"><span>#{String(run.id).padStart(4, '0')}</span><RunStatusLabel status={run.status} /></div>
                    <div className="run-body"><h2>{modeLabel(run.mode)} <span>{run.scope === 'all' ? '全部基金' : run.scope}</span></h2><p>{run.message || '—'}</p><div className="run-stats"><span>基金 {run.processed_funds}/{run.total_funds}</span><span>新主题 {run.new_posts}</span><span>新关联 {run.new_links}</span><span>新回复 {run.new_replies}</span><span className={run.error_count ? 'has-error' : ''}>错误 {run.error_count}</span></div>{run.last_error && <p className="run-error">{run.last_error}</p>}</div>
                    <div className="run-time"><span>{formatLocalTime(run.started_at)}</span><small>{run.finished_at ? `结束 ${formatLocalTime(run.finished_at)}` : '尚未结束'}</small>{['running', 'cancelling'].includes(run.status) && <button className="text-button danger" onClick={() => cancelRun(run.id)}>停止</button>}</div>
                  </article>
                ))}
                {!runs.length && <EmptyState title="还没有采集记录" text="先更新基金名单，再追加最新评论或续传历史。" action={() => openSync()} />}
              </div>
            </>
          )}
        </section>

        {detailOpen && <button className="detail-backdrop" aria-label="关闭详情" onClick={() => setDetailOpen(false)} />}
        <aside className={`detail-pane ${detailOpen ? 'open' : ''}`} aria-label="档案详情">
          {detailKind === 'post' && selectedPostId && (
            <PostDetailPanel detail={postDetail} loading={detailLoading} refreshing={refreshingPost} onClose={() => setDetailOpen(false)} onRefresh={refreshCurrentPost} onReplyPage={(page) => openPost(selectedPostId, page)} />
          )}
          {detailKind === 'fund' && selectedFund && (
            <FundDetailPanel fund={selectedFund} onClose={() => setDetailOpen(false)} onComments={() => viewFundComments(selectedFund.code)} onSync={(mode) => openSync(mode, selectedFund.code)} disabled={Boolean(activeRun)} />
          )}
          {!detailKind && <ArchiveGuide overview={overview} onOpenRuns={() => setView('runs')} />}
        </aside>
      </main>

      <footer className="footer"><span><Database size={14} />本地 SQLite · 数据仅在这台设备</span><span>来源：天天基金 / 东方财富基金吧公开页面</span><span>社区内容仅代表作者观点，不构成投资建议</span></footer>

      {syncOpen && (
        <div className="modal-layer" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setSyncOpen(false); }}>
          <section className="sync-modal" role="dialog" aria-modal="true" aria-labelledby="sync-title">
            <div className="modal-head"><div><span className="modal-kicker">MANUAL COLLECTION</span><h2 id="sync-title">新建采集任务</h2></div><button className="icon-button" autoFocus onClick={() => setSyncOpen(false)} aria-label="关闭"><X size={20} /></button></div>
            <form onSubmit={submitSync}>
              <fieldset className="mode-picker"><legend>任务类型</legend>{([
                ['latest', '追加最新', '从第一页向后读取，遇到已保存记录后停止'],
                ['backfill', '续传历史', '从每只基金保存的页码继续向更早历史回填'],
                ['funds', '更新基金名单', '重新筛选规模大于 10 亿元的基金并补齐档案'],
              ] as const).map(([value, title, text]) => <label key={value} className={syncForm.mode === value ? 'chosen' : ''}><input type="radio" name="mode" value={value} checked={syncForm.mode === value} onChange={() => setSyncForm({ ...syncForm, mode: value, maxPages: value === 'backfill' ? 5 : 3 })} /><span><strong>{title}</strong><small>{text}</small></span>{syncForm.mode === value && <Check size={17} />}</label>)}</fieldset>
              {syncForm.mode !== 'funds' && <>
                <div className="modal-grid"><label>采集范围<select value={syncForm.scope} onChange={(e) => setSyncForm({ ...syncForm, scope: e.target.value as 'all' | 'current' })}><option value="all">全部符合条件的基金</option><option value="current" disabled={!activeFundCode}>当前基金 {activeFundCode || '（未选择）'}</option></select></label><label>每只基金最多页数<input type="number" min={1} max={syncForm.mode === 'backfill' ? 100 : 20} value={syncForm.maxPages} onChange={(e) => setSyncForm({ ...syncForm, maxPages: Number(e.target.value) })} /></label></div>
                <label className="check-row"><input type="checkbox" checked={syncForm.fetchDetails} onChange={(e) => setSyncForm({ ...syncForm, fetchDetails: e.target.checked })} /><span><strong>同时抓取正文与回复</strong><small>关闭时只保存标题和列表元数据，速度更快；完整研究库建议开启。</small></span></label>
                <label className="check-row"><input type="checkbox" checked={syncForm.refreshFunds} onChange={(e) => setSyncForm({ ...syncForm, refreshFunds: e.target.checked })} /><span><strong>先更新基金规模名单</strong><small>适合季度披露后使用，会明显增加本次任务时间。</small></span></label>
              </>}
              <div className="modal-note"><CircleAlert size={17} /><p>采集仅访问公开页面，默认每次请求间隔约 350 毫秒；遇到限流或访问限制会停止，不绕过验证。大规模历史回填可能需要多次运行。</p></div>
              <div className="modal-actions"><button type="button" className="secondary-action" onClick={() => setSyncOpen(false)}>取消</button><button type="submit" className="primary-action" disabled={syncSubmitting || (syncForm.scope === 'current' && !activeFundCode)}><Play size={16} />{syncSubmitting ? '正在创建…' : '开始采集'}</button></div>
            </form>
          </section>
        </div>
      )}
      {toast && <div className="toast" role="status"><span>{toast}</span><button onClick={() => setToast('')} aria-label="关闭提示"><X size={15} /></button></div>}
    </div>
  );
}

function NavButton({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return <button className={active ? 'active' : ''} onClick={onClick} aria-current={active ? 'page' : undefined}>{icon}{children}</button>;
}
function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className="stat"><span>{label}</span><strong>{value}</strong><small>{note}</small></div>;
}
function PostDetailPanel({ detail, loading, refreshing, onClose, onRefresh, onReplyPage }: { detail: PostDetail | null; loading: boolean; refreshing: boolean; onClose: () => void; onRefresh: () => void; onReplyPage: (page: number) => void }) {
  if (loading && !detail) return <><DetailHeader label="COMMENT" onClose={onClose} /><LoadingState text="正在打开评论档案…" /></>;
  if (!detail) return <><DetailHeader label="COMMENT" onClose={onClose} /><EmptyState title="无法打开评论" text="请重新选择一条记录。" /></>;
  return <div className="detail-content">
    <DetailHeader label={`COMMENT / ${detail.post_id}`} onClose={onClose} />
    <div className="detail-title"><span className="detail-time">{formatSourceTime(detail.published_at)}</span><h2>{detail.title}</h2><p>{detail.author_name || '匿名用户'} · {detail.source_bar_name || detail.source_bar_code}</p></div>
    <div className="detail-actions"><a className="secondary-action" href={detail.source_url} target="_blank" rel="noreferrer">查看原帖<ExternalLink size={14} /></a><button className="text-button" onClick={onRefresh} disabled={refreshing}><RefreshCw size={14} />{refreshing ? '正在更新…' : '更新正文与回复'}</button></div>
    <section className="original-content"><h3>正文</h3>{detail.content ? <p>{detail.content}</p> : <div className="pending-content"><FileText size={22} /><strong>这条记录目前只有列表元数据</strong><p>点击“更新正文与回复”读取公开原帖；不会在后台自动发起请求。</p><button className="secondary-action" onClick={onRefresh} disabled={refreshing}>读取正文</button></div>}</section>
    <div className="related-funds"><h3>归档基金</h3><p>{detail.funds || '—'}</p></div>
    <section className="replies-section"><div className="replies-head"><h3>本地回复 <span>{formatInteger(detail.replyTotal)}</span></h3><small>源站标记 {formatInteger(detail.reply_count)} 条</small></div>{detail.replies.map((reply) => <article className="reply" key={reply.reply_id}><div><strong>{reply.author_name || '匿名用户'}</strong><time>{formatSourceTime(reply.published_at)}</time></div><p>{reply.content || '（无文字内容）'}</p><a href={reply.source_url} target="_blank" rel="noreferrer" aria-label="查看回复原文"><ArrowUpRight size={13} />原文</a></article>)}{!detail.replies.length && <p className="muted-copy">本地尚无回复记录。可更新正文与回复，或源站本身没有回复。</p>}</section>
    <Pagination page={detail.replyPage} pageSize={detail.replyPageSize} total={detail.replyTotal} onChange={onReplyPage} compact />
  </div>;
}
function FundDetailPanel({ fund, onClose, onComments, onSync, disabled }: { fund: Fund; onClose: () => void; onComments: () => void; onSync: (mode: 'latest' | 'backfill') => void; disabled: boolean }) {
  return <div className="detail-content"><DetailHeader label={`FUND / ${fund.code}`} onClose={onClose} /><div className="detail-title"><span className="detail-time">{fund.fund_type || '基金档案'}</span><h2>{fund.name}</h2><p>{fund.company || '基金公司待补'} · {fund.manager || '基金经理待补'}</p></div><div className="fund-facts"><div><span>最新净资产</span><strong>{formatScale(fund.scale_yuan)}</strong><small>{fund.scale_report_date ? `报告期 ${fund.scale_report_date}` : '规模报告期待补档案'}</small></div><div><span>本地主题 / 源站列表</span><strong>{formatInteger(fund.post_count)}</strong><small>源站列表标记 {formatInteger(fund.remote_count)} 条</small></div><div><span>本地时间覆盖</span><strong className="small-value">{shortDate(fund.oldest_seen_at)} — {shortDate(fund.newest_seen_at)}</strong><small>{fund.backfill_complete ? '已到达源站可见历史末尾' : `历史断点：第 ${fund.next_page || 1} 页`}</small></div></div><div className="fund-detail-actions"><button className="primary-action" onClick={onComments}>查看此基金评论<MessageSquareText size={15} /></button><button className="secondary-action" disabled={disabled} onClick={() => onSync('latest')}>追加最新</button><button className="secondary-action" disabled={disabled || Boolean(fund.backfill_complete)} onClick={() => onSync('backfill')}>续传历史</button></div><a className="source-link" href={fund.source_url} target="_blank" rel="noreferrer">天天基金档案<ExternalLink size={14} /></a><a className="source-link" href={`https://guba.eastmoney.com/list,of${fund.code}.html`} target="_blank" rel="noreferrer">东方财富基金吧<ExternalLink size={14} /></a>{fund.last_error && <div className="inline-warning"><CircleAlert size={16} />{fund.last_error}</div>}<div className="source-definition"><h3>筛选口径</h3><p>规模采用天天基金返回的最新净资产原值，严格大于 1,000,000,000 元。不同份额代码分别归档，不合并 A/C 等份额。</p></div></div>;
}
function ArchiveGuide({ overview, onOpenRuns }: { overview: Overview | null; onOpenRuns: () => void }) {
  return <div className="archive-guide"><div className="guide-index">ARCHIVE NOTES</div><h2>公开评论的<br />本地研究底稿</h2><p>这里保存基金吧中公开展示的主题、正文与回复，并保留原始链接。源站删除、修改或限制历史访问时，本地记录不会自动消失，也不声称覆盖不可见内容。</p><dl><div><dt>规模阈值</dt><dd>严格大于 10 亿元</dd></div><div><dt>历史回填完成</dt><dd>{formatInteger(overview?.completedFunds)} 只基金</dd></div><div><dt>数据库体积</dt><dd>{formatBytes(overview?.databaseBytes)}</dd></div><div><dt>检索方式</dt><dd>{overview?.searchMode === 'trigram' ? 'SQLite 全文索引' : 'SQLite 模糊匹配'}</dd></div></dl><button className="text-button" onClick={onOpenRuns}><Layers3 size={15} />查看采集记录</button><div className="guide-note"><Clock3 size={16} /><p>“追加最新”用于日常增量；“续传历史”按页保存断点。全部历史是一项可恢复的长任务，不会在打开页面时自动运行。</p></div></div>;
}
function DetailHeader({ label, onClose }: { label: string; onClose: () => void }) { return <div className="detail-header"><span>{label}</span><button className="icon-button" onClick={onClose} aria-label="关闭详情"><X size={18} /></button></div>; }
function CrawlStatus({ fund }: { fund: Fund }) { if (fund.backfill_complete) return <span className="crawl-status complete"><Check size={13} />已采到末尾</span>; if (fund.last_synced_at) return <span className="crawl-status">断点第 {fund.next_page || 1} 页</span>; return <span className="crawl-status pending">尚未采集</span>; }
function RunStatusLabel({ status }: { status: SyncRun['status'] }) { const labels = { running: '运行中', cancelling: '停止中', completed: '已完成', cancelled: '已停止', failed: '失败', paused: '已暂停', interrupted: '已中断' }; return <span className={`run-status status-${status}`}>{labels[status]}</span>; }
function Pagination({ page, pageSize, total, onChange, compact = false }: { page: number; pageSize: number; total: number; onChange: (page: number) => void; compact?: boolean }) { const pages = Math.max(1, Math.ceil(total / pageSize)); if (total <= pageSize) return null; return <nav className={`pagination ${compact ? 'compact' : ''}`} aria-label="分页"><button onClick={() => onChange(page - 1)} disabled={page <= 1}><ChevronLeft size={16} />上一页</button><span>第 {page} / {pages} 页</span><button onClick={() => onChange(page + 1)} disabled={page >= pages}>下一页<ChevronRight size={16} /></button></nav>; }
function EmptyState({ title, text, action }: { title: string; text: string; action?: () => void }) { return <div className="empty-state"><MessageSquareText size={28} /><h3>{title}</h3><p>{text}</p>{action && <button className="secondary-action" onClick={action}>开始采集</button>}</div>; }
function LoadingState({ text }: { text: string }) { return <div className="loading-state" role="status"><span className="loading-line" /><p>{text}</p></div>; }
function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) { return <div className="error-state"><CircleAlert size={22} /><div><strong>读取失败</strong><p>{message}</p></div><button className="secondary-action" onClick={onRetry}>重试</button></div>; }
function queryString(values: object) { const params = new URLSearchParams(); Object.entries(values).forEach(([key, value]) => { if (value !== '' && value !== undefined && value !== null) params.set(key, String(value)); }); return params.toString(); }
function errorMessage(error: unknown) { return error instanceof Error ? error.message : '发生未知错误。'; }
function formatInteger(value?: number | null) { return value === undefined || value === null ? '—' : new Intl.NumberFormat('zh-CN').format(value); }
function formatScale(value?: number) { return value ? `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(value / 100000000)} 亿元` : '—'; }
function formatBytes(value?: number) { if (!value) return '0 MB'; return `${(value / 1024 / 1024).toFixed(value > 100 * 1024 * 1024 ? 0 : 1)} MB`; }
function shortDate(value?: string | null) { return value ? datePart(value) : '—'; }
function datePart(value?: string | null) { return value ? value.slice(0, 10) : '—'; }
function timePart(value?: string | null) { return value && value.length >= 16 ? value.slice(11, 16) : ''; }
function formatSourceTime(value?: string | null) { return value ? value.replace('T', ' ').slice(0, 19) : '时间未知'; }
function formatLocalTime(value?: string | null) { if (!value) return '—'; const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
function makeExcerpt(post: Post) { const text = post.content || '正文尚未抓取。此条保留源站标题、作者、时间、阅读和回复数。'; return text.length > 150 ? `${text.slice(0, 150)}…` : text; }
function modeLabel(mode: SyncRun['mode']) { return mode === 'latest' ? '追加最新' : mode === 'backfill' ? '续传历史' : '更新基金名单'; }
