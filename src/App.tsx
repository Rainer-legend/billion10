import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ChevronDown, Landmark, LogOut, Play, RefreshCw, Search, Square, X } from 'lucide-react';
import { api, type Fund, type Overview, type Page, type Post, type PostDetail, type SyncRun } from './lib/api';
import { datePart, errorMessage, formatInteger, modeLabel, queryString, timePart } from './lib/format';
import { FundPanel, type PostParams } from './components/FundPanel';
import { FundTable } from './components/FundTable';
import { Pager } from './components/Pager';
import { PostSearchTable } from './components/PostSearchTable';
import { RunsTable } from './components/RunsTable';
import { EmptyState, ErrorState, LoadingState } from './components/States';
import { SyncModal, type SyncForm } from './components/SyncModal';
import './App.css';

type View = 'funds' | 'runs';
type Scope = 'funds' | 'posts';
interface FundParams { query: string; sort: string; order: string; posts: string; page: number; pageSize: number; }

const emptyFunds: Page<Fund> = { items: [], total: 0, page: 1, pageSize: 30 };
const emptyPosts: Page<Post> = { items: [], total: 0, page: 1, pageSize: 30 };
const initialFundParams: FundParams = { query: '', sort: 'scale', order: 'desc', posts: '', page: 1, pageSize: 30 };
const initialSearchParams: PostParams = { query: '', fund: '', from: '', to: '', sort: 'newest', content: 'all', page: 1, pageSize: 30 };
const initialPanelParams: PostParams = { query: '', fund: '', from: '', to: '', sort: 'newest', content: 'all', page: 1, pageSize: 20 };
const initialSyncForm: SyncForm = { mode: 'latest', scope: 'all', maxPages: 3, maxPosts: 50, fetchDetails: true, refreshFunds: false };

function fundFromUrl(): string | null {
  const code = new URLSearchParams(window.location.search).get('fund');
  return code && /^\d{6}$/.test(code) ? code : null;
}

function syncUrl(code: string | null) {
  const url = new URL(window.location.href);
  if (code) url.searchParams.set('fund', code);
  else url.searchParams.delete('fund');
  window.history.replaceState(null, '', url);
}

/** 只接受最后一次请求的结果，避免快速切换时旧响应覆盖新数据。 */
function useRequestGuard() {
  const ref = useRef(0);
  const begin = useCallback(() => { ref.current += 1; return ref.current; }, []);
  const isCurrent = useCallback((id: number) => ref.current === id, []);
  return useMemo(() => ({ begin, isCurrent }), [begin, isCurrent]);
}

export default function App() {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [view, setView] = useState<View>('funds');
  const [scope, setScope] = useState<Scope>('funds');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [runs, setRuns] = useState<SyncRun[]>([]);

  const [fundParams, setFundParams] = useState<FundParams>(initialFundParams);
  const [fundDraft, setFundDraft] = useState('');
  const [funds, setFunds] = useState<Page<Fund>>(emptyFunds);
  const [fundsLoading, setFundsLoading] = useState(false);
  const [fundsError, setFundsError] = useState('');

  const [searchParams, setSearchParams] = useState<PostParams>(initialSearchParams);
  const [searchDraft, setSearchDraft] = useState<PostParams>(initialSearchParams);
  const [searchPosts, setSearchPosts] = useState<Page<Post>>(emptyPosts);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');

  const [selectedCode, setSelectedCode] = useState<string | null>(fundFromUrl);
  const [panelFund, setPanelFund] = useState<Fund | null>(null);
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelError, setPanelError] = useState('');
  const [panelParams, setPanelParams] = useState<PostParams>(() => ({ ...initialPanelParams, fund: selectedCode ?? '' }));
  const [panelDraft, setPanelDraft] = useState<PostParams>(panelParams);
  const [panelPosts, setPanelPosts] = useState<Page<Post>>(emptyPosts);
  const [panelPostsLoading, setPanelPostsLoading] = useState(false);
  const [panelPostsError, setPanelPostsError] = useState('');

  const [expandedPostId, setExpandedPostId] = useState<number | null>(null);
  const [pinnedPostId, setPinnedPostId] = useState<number | null>(null);
  const [replyPage, setReplyPage] = useState(1);
  const [postDetail, setPostDetail] = useState<PostDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [refreshingPost, setRefreshingPost] = useState(false);

  const [syncOpen, setSyncOpen] = useState(false);
  const [syncForm, setSyncForm] = useState<SyncForm>(initialSyncForm);
  const [syncSubmitting, setSyncSubmitting] = useState(false);
  const [toast, setToast] = useState('');
  const [signingOut, setSigningOut] = useState(false);

  const fundsGuard = useRequestGuard();
  const searchGuard = useRequestGuard();
  const panelGuard = useRequestGuard();
  const postsGuard = useRequestGuard();
  const detailGuard = useRequestGuard();
  const wasRunning = useRef(false);

  const activeRun = overview?.activeRun;
  const access = overview?.access;
  const canWrite = Boolean(overview?.quality) && (access?.canWrite ?? true);
  const needsFunds = Boolean(access && overview?.funds === 0 && !activeRun);
  const activeRunId = activeRun?.id;
  const activePostId = pinnedPostId ?? expandedPostId;

  async function logout() {
    setSigningOut(true);
    try {
      await api('/api/logout', { method: 'POST' });
      if ('BroadcastChannel' in window) {
        const channel = new BroadcastChannel('archive-session');
        channel.postMessage('logout');
        channel.close();
      }
      window.location.replace('/login');
    } catch {
      setSigningOut(false);
      setToast('退出登录失败，请检查网络后重试。');
    }
  }

  useEffect(() => {
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel('archive-session') : null;
    if (channel) channel.onmessage = () => window.location.replace('/login');
    let timer: number;
    let disposed = false;
    const verify = async () => {
      if (document.hidden) return;
      try {
        const session = await api<{ remainingMs: number }>('/api/session');
        if (disposed) return;
        window.clearTimeout(timer);
        // 30 天超出浏览器单次定时器上限，长会话分段复核。
        timer = window.setTimeout(verify, Math.min(session.remainingMs + 100, 24 * 60 * 60 * 1000));
      } catch {
        if (!disposed) setToast('无法确认登录状态，请刷新页面。');
      }
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) void verify(); };
    void verify();
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', verify);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      channel?.close();
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', verify);
    };
  }, []);

  const loadOverview = useCallback(async () => {
    try { setOverview(await api<Overview>('/api/overview')); }
    catch (error) { setToast(errorMessage(error)); }
  }, []);

  const loadRuns = useCallback(async () => {
    try { setRuns((await api<{ items: SyncRun[] }>('/api/runs?limit=30')).items); }
    catch (error) { setToast(errorMessage(error)); }
  }, []);

  const loadFunds = useCallback(async () => {
    const id = fundsGuard.begin();
    setFundsLoading(true);
    setFundsError('');
    try {
      const data = await api<Page<Fund>>('/api/funds?' + queryString(fundParams));
      if (fundsGuard.isCurrent(id)) setFunds(data);
    } catch (error) {
      if (fundsGuard.isCurrent(id)) setFundsError(errorMessage(error));
    } finally {
      if (fundsGuard.isCurrent(id)) setFundsLoading(false);
    }
  }, [fundParams, fundsGuard]);

  const loadSearchPosts = useCallback(async () => {
    const id = searchGuard.begin();
    setSearchLoading(true);
    setSearchError('');
    try {
      const data = await api<Page<Post>>('/api/posts?' + queryString(searchParams));
      if (searchGuard.isCurrent(id)) setSearchPosts(data);
    } catch (error) {
      if (searchGuard.isCurrent(id)) setSearchError(errorMessage(error));
    } finally {
      if (searchGuard.isCurrent(id)) setSearchLoading(false);
    }
  }, [searchParams, searchGuard]);

  const loadPanelFund = useCallback(async () => {
    const id = panelGuard.begin();
    if (!selectedCode) return;
    setPanelLoading(true);
    setPanelError('');
    try {
      const data = await api<Fund>('/api/funds/' + selectedCode);
      if (panelGuard.isCurrent(id)) setPanelFund(data);
    } catch (error) {
      if (panelGuard.isCurrent(id)) setPanelError(errorMessage(error));
    } finally {
      if (panelGuard.isCurrent(id)) setPanelLoading(false);
    }
  }, [selectedCode, panelGuard]);

  const loadPanelPosts = useCallback(async () => {
    const id = postsGuard.begin();
    if (!panelParams.fund) return;
    setPanelPostsLoading(true);
    setPanelPostsError('');
    try {
      const data = await api<Page<Post>>('/api/posts?' + queryString(panelParams));
      if (postsGuard.isCurrent(id)) setPanelPosts(data);
    } catch (error) {
      if (postsGuard.isCurrent(id)) setPanelPostsError(errorMessage(error));
    } finally {
      if (postsGuard.isCurrent(id)) setPanelPostsLoading(false);
    }
  }, [panelParams, postsGuard]);

  useEffect(() => { loadOverview(); loadRuns(); }, [loadOverview, loadRuns]);
  useEffect(() => { loadFunds(); }, [loadFunds]);
  useEffect(() => { loadSearchPosts(); }, [loadSearchPosts]);
  useEffect(() => { loadPanelFund(); }, [loadPanelFund]);
  useEffect(() => { loadPanelPosts(); }, [loadPanelPosts]);

  // 定时任务由服务端发起，空闲时只在已配置计划的页面检查。
  useEffect(() => {
    if (!overview?.schedule || activeRunId) return;
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const latest = await api<Overview>('/api/overview');
        setOverview(latest);
        if (latest.lastRun?.id !== overview.lastRun?.id) {
          loadRuns(); loadFunds(); loadSearchPosts(); loadPanelFund(); loadPanelPosts();
        }
      } catch (error) { setToast(errorMessage(error)); }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [overview?.schedule, overview?.lastRun?.id, activeRunId, loadRuns, loadFunds, loadSearchPosts, loadPanelFund, loadPanelPosts]);

  // 采集任务运行期间轮询进度；结束后刷新列表与面板。
  useEffect(() => {
    if (!activeRunId) {
      if (wasRunning.current) {
        loadOverview(); loadFunds(); loadSearchPosts(); loadPanelFund(); loadPanelPosts();
      }
      wasRunning.current = false;
      return;
    }
    wasRunning.current = true;
    const timer = window.setInterval(() => { loadOverview(); loadRuns(); }, 2000);
    return () => window.clearInterval(timer);
  }, [activeRunId, loadOverview, loadRuns, loadFunds, loadSearchPosts, loadPanelFund, loadPanelPosts]);

  const selectFund = useCallback((code: string | null) => {
    if (code === selectedCode) return;
    setExpandedPostId(null);
    setPinnedPostId(null);
    setReplyPage(1);
    setPanelFund(null);
    setPanelError('');
    setPanelPosts(emptyPosts);
    setPanelPostsError('');
    setPanelParams(code ? { ...initialPanelParams, fund: code } : initialPanelParams);
    setPanelDraft(code ? { ...initialPanelParams, fund: code } : initialPanelParams);
    setSelectedCode(code);
    syncUrl(code);
  }, [selectedCode]);

  useEffect(() => {
    if (!activePostId) { setPostDetail(null); return; }
    const id = detailGuard.begin();
    setDetailLoading(true);
    api<PostDetail>('/api/posts/' + activePostId + '?replyPage=' + replyPage)
      .then((data) => { if (detailGuard.isCurrent(id)) setPostDetail(data); })
      .catch((error) => { if (detailGuard.isCurrent(id)) setToast(errorMessage(error)); })
      .finally(() => { if (detailGuard.isCurrent(id)) setDetailLoading(false); });
  }, [activePostId, replyPage, detailGuard, activeRunId, overview?.lastRun?.id]);

  const togglePost = useCallback((postId: number) => {
    setPinnedPostId(null);
    setReplyPage(1);
    setExpandedPostId((current) => (current === postId ? null : postId));
  }, []);

  // 全库搜索结果：右侧定位到所属基金，并把这条评论固定在面板顶部。
  const openSearchPost = useCallback((post: Post) => {
    const codes = (post.fund_codes || '').split(',').filter(Boolean);
    const current = selectedCode || '';
    const code = codes.includes(current) ? current : codes[0] || post.source_bar_code.replace(/^of/, '');
    if (!/^\d{6}$/.test(code)) { setToast('这条评论没有关联的基金档案。'); return; }
    selectFund(code);
    setPinnedPostId(post.post_id);
  }, [selectedCode, selectFund]);

  const refreshPost = useCallback(async () => {
    if (!activePostId) return;
    setRefreshingPost(true);
    try {
      await api('/api/posts/' + activePostId + '/refresh', { method: 'POST' });
      setPostDetail(await api<PostDetail>('/api/posts/' + activePostId + '?replyPage=' + replyPage));
      await Promise.all([loadPanelPosts(), loadSearchPosts(), loadPanelFund(), loadFunds(), loadOverview()]);
      setToast('原帖正文已更新。');
    } catch (error) {
      setToast(errorMessage(error));
    } finally {
      setRefreshingPost(false);
    }
  }, [activePostId, replyPage, loadPanelPosts, loadSearchPosts, loadPanelFund, loadFunds, loadOverview]);

  const openSync = useCallback((mode: SyncForm['mode'] = 'latest') => {
    setSyncForm({ mode, scope: selectedCode ? 'current' : 'all', maxPages: mode === 'backfill' ? 5 : 3, maxPosts: 50, fetchDetails: true, refreshFunds: false });
    setSyncOpen(true);
  }, [selectedCode]);

  async function submitSync(event: FormEvent) {
    event.preventDefault();
    setSyncSubmitting(true);
    try {
      const body = {
        mode: syncForm.mode,
        fundCode: syncForm.mode !== 'funds' && syncForm.scope === 'current' ? selectedCode || '' : '',
        maxPages: syncForm.maxPages,
        maxPosts: syncForm.maxPosts,
        fetchDetails: syncForm.fetchDetails,
        refreshFunds: (syncForm.mode === 'backfill' || syncForm.mode === 'latest') && syncForm.refreshFunds,
        profileLimit: syncForm.mode === 'funds' || syncForm.refreshFunds ? 100000 : 0,
      };
      await api('/api/sync', { method: 'POST', body: JSON.stringify(body) });
      setSyncOpen(false);
      const latest = await api<Overview>('/api/overview');
      setOverview(latest);
      if (latest.activeRun) setToast('任务已开始，可继续浏览已归档的数据。');
      else {
        setToast(latest.lastRun?.message || '请查看采集记录。');
        await Promise.all([loadFunds(), loadSearchPosts(), loadPanelFund(), loadPanelPosts()]);
      }
      await loadRuns();
    } catch (error) {
      setToast(errorMessage(error));
    } finally {
      setSyncSubmitting(false);
    }
  }

  async function cancelRun(id: number) {
    try {
      await api('/api/sync/' + id + '/cancel', { method: 'POST' });
      setToast('已请求停止，当前网络请求完成后任务会安全结束。');
      await loadOverview();
    } catch (error) {
      setToast(errorMessage(error));
    }
  }

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!syncOpen || selectedCode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSyncOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [syncOpen, selectedCode]);

  function applyFundSearch(event: FormEvent) {
    event.preventDefault();
    setFundParams({ ...fundParams, query: fundDraft, page: 1 });
  }

  function toggleSort(nextSort: string) {
    const defaultOrder = nextSort === 'code' || nextSort === 'name' ? 'asc' : 'desc';
    const order = fundParams.sort === nextSort ? (fundParams.order === 'asc' ? 'desc' : 'asc') : defaultOrder;
    setFundParams({ ...fundParams, sort: nextSort, order, page: 1 });
  }

  function changeFundPage(page: number) {
    setFundParams({ ...fundParams, page });
  }

  function applySearchFilters(next: PostParams) {
    setSearchDraft(next);
    setSearchParams({ ...next, page: 1 });
  }

  function changeSearchPage(page: number) {
    setSearchParams({ ...searchParams, page });
  }

  function applyPanelFilters(next: PostParams) {
    setPanelDraft(next);
    setPanelParams({ ...next, page: 1 });
  }

  function resetPanelFilters() {
    const next = { ...initialPanelParams, fund: panelParams.fund };
    setPanelDraft(next);
    setPanelParams(next);
  }

  function changePanelPage(page: number) {
    setPanelParams({ ...panelParams, page });
    document.querySelector('.panel .comments')?.scrollIntoView({ block: 'start' });
  }

  const quality = overview?.quality;
  const progress = activeRun?.total_funds ? Math.min(100, Math.round((activeRun.processed_funds / activeRun.total_funds) * 100)) : 0;
  const visibleDetail = postDetail && postDetail.post_id === activePostId ? postDetail : null;

  const list = scope === 'funds' ? funds : searchPosts;
  const listParams = scope === 'funds' ? fundParams : searchParams;
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tableRef.current?.scrollTo({ top: 0 });
  }, [listParams]);

  const footnote = (
    <footer className="footnote">
      {view === 'funds' && scope === 'funds' && <p><b>近一年收益率</b> 采用天天基金各份额截至净值日的近一年涨跌幅，随基金名单更新。暂无数据时显示“—”。</p>}
      {view === 'funds' && scope === 'funds' && <p><b>月均发帖</b> 按已采主题帖的发布时间统计，只计有发帖的月份，排除社区规则帖、无日期记录和回复。采集不完整时，月均值仅反映已存档的帖子。</p>}
      <p><b>口径说明</b> 规模采用天天基金最新净资产原值，严格大于 10 亿元；A/C 等份额分别归档，不合并。“源站列表标记”不等于已全部入库。</p>
      <p>数据来源：天天基金 / 东方财富基金吧公开页面。社区内容仅代表作者观点，不构成投资建议。</p>
    </footer>
  );

  const overlays = (
    <>
      {canWrite && syncOpen && (
        <SyncModal
          form={syncForm}
          activeFundCode={selectedCode}
          submitting={syncSubmitting}
          commentSource={overview?.commentSource ?? 'unconfigured'}
          repairCount={syncForm.scope === 'current' ? panelFund?.quality?.toRepair : quality?.toRepair}
          onChange={setSyncForm}
          onClose={() => setSyncOpen(false)}
          onSubmit={submitSync}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button onClick={() => setToast('')} aria-label="关闭提示"><X size={14} /></button>
        </div>
      )}
    </>
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><Landmark size={18} aria-hidden="true" /><span>基金评论档案</span></div>
        <nav className="nav" aria-label="主导航">
          <button className={view === 'funds' ? 'active' : undefined} aria-current={view === 'funds' ? 'page' : undefined} onClick={() => setView('funds')}>基金列表</button>
          <button className={view === 'runs' ? 'active' : undefined} aria-current={view === 'runs' ? 'page' : undefined} onClick={() => { setView('runs'); loadOverview(); loadRuns(); }}>采集记录</button>
        </nav>
        <div className="topbar-right">
          <span className={access && !canWrite ? 'topbar-note read-only' : 'topbar-note'}>{access
            ? <><span>{access.cloud ? '云端档案' : '本地档案'} · {access.user} · </span>{access.canWrite ? '管理员' : '只读'}</>
            : overview && '本地 SQLite · 数据仅在这台设备'}</span>
          {canWrite && <button className="btn btn-primary" onClick={() => openSync(needsFunds ? 'funds' : 'latest')} disabled={Boolean(activeRun)}>
            <RefreshCw size={14} />{activeRun ? '采集中…' : '手动更新'}
          </button>}
          <button className="btn logout" aria-label="退出登录" title="退出登录" disabled={signingOut} onClick={logout}>
            <LogOut size={15} aria-hidden="true" /><span>退出登录</span>
          </button>
        </div>
      </header>

      <div className="page-content" key={view}>
        <button
          className="overview-toggle"
          aria-expanded={overviewOpen}
          aria-controls="report-overview"
          onClick={() => setOverviewOpen(!overviewOpen)}
        >
          概览与数据质量 <ChevronDown size={14} aria-hidden="true" />
        </button>
        <div id="report-overview">
          <section className="page-head">
            <div>
              <h1>{view === 'funds' ? '基金列表' : '采集记录'}</h1>
              <p>
                {view === 'funds'
                  ? '公募基金单一份额最新规模须大于 10 亿元。点击已采评论数或基金行查看评论。'
                  : overview?.schedule || '只采集原帖，保留历史回复。'}
              </p>
            </div>
            <div className="kpis">
              <Kpi label="基金" value={formatInteger(overview?.funds)} note={'有评论 ' + formatInteger(overview?.fundsWithPosts) + ' 只'} />
              <Kpi label="主题记录" value={formatInteger(overview?.posts)} note={quality ? formatInteger(overview?.detailedPosts) + ' 条正文非空' : '等待质量核验'} />
              <Kpi label="历史回复" value={formatInteger(overview?.replies)} note="仅保留已有记录" />
              <Kpi label="最新发帖" value={datePart(overview?.latestPostAt)} note={timePart(overview?.latestPostAt) || '等待首次采集'} />
            </div>
          </section>

          {overview && !quality && <div className="quality-summary">当前后台尚未加载质量核验功能，请使用新版服务。此页面仅供浏览。</div>}
          {quality && (
            <div className="quality-summary" aria-label="数据质量">
              <strong>待补采 {formatInteger(quality.toRepair)} 条</strong>
              <span>验证页 {formatInteger(quality.blocked)}</span>
              <span>空正文 {formatInteger(quality.empty)}</span>
              <span>仅列表 {formatInteger(quality.pending)}</span>
              <span>缺规模报告期 {formatInteger(overview?.missingReportDates)} 只</span>
              <button className="btn btn-sm" onClick={() => {
                setView('funds'); setScope('posts'); applySearchFilters({ ...initialSearchParams, content: 'repair' });
              }}>查看异常</button>
              {canWrite && <button className="btn btn-sm" disabled={Boolean(activeRun) || !quality.toRepair} onClick={() => {
                setSyncForm({ ...initialSyncForm, mode: 'repair' }); setSyncOpen(true);
              }}>补采原帖</button>}
            </div>
          )}
        </div>
        {activeRun && (
          <div className="run-banner" aria-live="polite">
            <span className="status active">运行中</span>
            <strong>{modeLabel(activeRun.mode)} · {activeRun.scope === 'all' ? '全部基金' : activeRun.scope}</strong>
            <span className="run-message">{activeRun.message}</span>
            <div className="run-progress" aria-hidden="true"><span style={{ width: progress + '%' }} /></div>
            <span className="num run-count">{activeRun.processed_funds} / {activeRun.total_funds || '—'}</span>
            {canWrite && <button className="btn btn-sm" onClick={() => cancelRun(activeRun.id)}><Square size={12} />停止</button>}
          </div>
        )}

        {view === 'funds' ? (
          <main className="workspace">
            <section className="list-pane" aria-label={scope === 'funds' ? '基金列表' : '全库评论搜索'}>
              <div className="toolbar">
                <div className="segmented" role="group" aria-label="列表范围">
                  <button className={scope === 'funds' ? 'active' : undefined} aria-pressed={scope === 'funds'} onClick={() => setScope('funds')}>基金</button>
                  <button className={scope === 'posts' ? 'active' : undefined} aria-pressed={scope === 'posts'} onClick={() => setScope('posts')}>全库评论</button>
                </div>

                {scope === 'funds' ? (
                  <>
                    <form className="search" onSubmit={applyFundSearch}>
                      <Search size={14} aria-hidden="true" />
                      <input value={fundDraft} onChange={(event) => setFundDraft(event.target.value)} placeholder="搜索基金代码、名称或公司" aria-label="搜索基金" />
                    </form>
                    <button
                      className={fundParams.posts === '1' ? 'chip active' : 'chip'}
                      aria-pressed={fundParams.posts === '1'}
                      onClick={() => setFundParams({ ...fundParams, posts: fundParams.posts === '1' ? '' : '1', page: 1 })}
                    >
                      仅看有评论
                    </button>
                    <select
                      className="select"
                      aria-label="基金排序"
                      value={fundParams.sort + '_' + fundParams.order}
                      onChange={(event) => {
                        const [sort, order] = event.target.value.split('_');
                        setFundParams({ ...fundParams, sort, order, page: 1 });
                      }}
                    >
                      <option value="comments_desc">已采评论 多→少</option>
                      <option value="comments_asc">已采评论 少→多</option>
                      <option value="monthly_desc">月均发帖 多→少</option>
                      <option value="monthly_asc">月均发帖 少→多</option>
                      <option value="annual_desc">近一年收益率 高→低</option>
                      <option value="annual_asc">近一年收益率 低→高</option>
                      <option value="recent_desc">最近评论</option>
                      <option value="scale_desc">规模 大→小</option>
                      <option value="scale_asc">规模 小→大</option>
                      <option value="code_asc">代码 升序</option>
                      <option value="name_asc">名称 升序</option>
                    </select>
                  </>
                ) : (
                  <>
                    <form className="search" onSubmit={(event) => { event.preventDefault(); applySearchFilters(searchDraft); }}>
                      <Search size={14} aria-hidden="true" />
                      <input value={searchDraft.query} onChange={(event) => setSearchDraft({ ...searchDraft, query: event.target.value })} placeholder="搜索全库评论的标题、正文或作者" aria-label="搜索全库评论" />
                    </form>
                    <select className="select" aria-label="评论排序" value={searchDraft.sort} onChange={(event) => applySearchFilters({ ...searchDraft, sort: event.target.value })}>
                      <option value="newest">最新发帖</option>
                      <option value="oldest">最早发帖</option>
                      <option value="replies">回复最多</option>
                    </select>
                    <select className="select" aria-label="正文状态" value={searchDraft.content} onChange={(event) => applySearchFilters({ ...searchDraft, content: event.target.value })}>
                      <option value="all">全部记录</option>
                      <option value="ready">正文非空</option>
                      <option value="repair">全部待补采</option>
                      <option value="blocked">验证页</option>
                      <option value="empty">空正文</option>
                      <option value="pending">仅有列表</option>
                    </select>
                    <input className="input date" type="date" value={searchDraft.from} onChange={(event) => applySearchFilters({ ...searchDraft, from: event.target.value })} aria-label="开始日期" />
                    <input className="input date" type="date" value={searchDraft.to} onChange={(event) => applySearchFilters({ ...searchDraft, to: event.target.value })} aria-label="结束日期" />
                    <button className="btn btn-sm" onClick={() => applySearchFilters(searchDraft)}>查询</button>
                    <button className="btn btn-sm btn-link" onClick={() => applySearchFilters(initialSearchParams)}>重置</button>
                  </>
                )}
              </div>

              <div className="table-wrap" ref={tableRef} aria-busy={scope === 'funds' ? fundsLoading : searchLoading}>
                {scope === 'funds' ? (
                  fundsError ? <ErrorState message={fundsError} onRetry={loadFunds} /> : (
                    <>
                      {funds.items.length > 0 && (
                        <FundTable
                          funds={funds.items}
                          selectedCode={selectedCode}
                          sort={fundParams.sort}
                          order={fundParams.order}
                          onSort={toggleSort}
                          onSelect={(fund) => selectFund(fund.code)}
                        />
                      )}
                      {fundsLoading && <LoadingState text="正在读取基金列表…" />}
                      {!fundsLoading && !funds.items.length && (needsFunds ? (
                        <EmptyState
                          title="档案中还没有基金"
                          text={canWrite ? '首次使用请先更新基金名单，再选择基金采集评论。' : '请等待管理员更新基金名单。'}
                          action={canWrite && <button className="btn btn-primary" onClick={() => openSync('funds')}>更新基金名单</button>}
                        />
                      ) : <EmptyState title="没有匹配的基金" text="可清除搜索词，或取消“仅看有评论”。" />)}
                    </>
                  )
                ) : searchError ? (
                  <ErrorState message={searchError} onRetry={loadSearchPosts} />
                ) : (
                  <>
                    {searchPosts.items.length > 0 && <PostSearchTable posts={searchPosts.items} activePostId={activePostId} onOpen={openSearchPost} />}
                    {searchLoading && <LoadingState text="正在读取评论…" />}
                    {!searchLoading && !searchPosts.items.length && <EmptyState title="没有匹配的评论" text="可放宽关键词、日期或正文状态。" />}
                  </>
                )}
                {footnote}
              </div>
            </section>

            {selectedCode && (
              <FundPanel
                code={selectedCode}
                syncOpen={canWrite && syncOpen}
                fund={panelFund}
                loading={panelLoading}
                error={panelError}
                posts={panelPosts}
                postsLoading={panelPostsLoading}
                postsError={panelPostsError}
                params={panelParams}
                draft={panelDraft}
                expandedPostId={expandedPostId}
                pinnedPostId={pinnedPostId}
                detail={visibleDetail}
                detailLoading={detailLoading}
                refreshing={refreshingPost}
                canWrite={canWrite}
                syncDisabled={Boolean(activeRun)}
                canRefresh={Boolean(overview?.commentSource && overview.commentSource !== 'unconfigured' && !activeRun)}
                onClose={() => syncOpen ? setSyncOpen(false) : selectFund(null)}
                onRetryFund={loadPanelFund}
                onRetryPosts={loadPanelPosts}
                onDraftChange={setPanelDraft}
                onApplyFilters={applyPanelFilters}
                onResetFilters={resetPanelFilters}
                onPage={changePanelPage}
                onTogglePost={togglePost}
                onClosePinned={() => setPinnedPostId(null)}
                onReplyPage={setReplyPage}
                onRefreshPost={refreshPost}
                onSync={(mode) => openSync(mode)}
              >
                {overlays}
              </FundPanel>
            )}
          </main>
        ) : (
          <main className="runs-pane">
            <div className="toolbar">
              <span className="toolbar-note">最近 {runs.length} 次任务</span>
              {canWrite && <button className="btn btn-sm btn-primary" onClick={() => openSync(needsFunds ? 'funds' : 'latest')} disabled={Boolean(activeRun)}><Play size={12} />新建任务</button>}
            </div>
            <div className="table-wrap">
              {runs.length ? <RunsTable runs={runs} /> : (
                <EmptyState title="还没有采集记录" text={canWrite ? '先更新基金名单，再追加最新评论或续传历史。' : '管理员发起采集后，任务进度将显示在这里。'} />
              )}
              {footnote}
            </div>
          </main>
        )}
      </div>
      {view === 'funds' && (
        <Pager
          page={list.page}
          pageSize={list.pageSize}
          total={list.total}
          unit={scope === 'funds' ? '只基金' : '条评论'}
          onChange={scope === 'funds' ? changeFundPage : changeSearchPage}
        />
      )}

      {(!selectedCode || view !== 'funds') && overlays}
    </div>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="kpi">
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}
