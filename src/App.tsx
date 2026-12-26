import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Landmark, Play, RefreshCw, Search, Square, X } from 'lucide-react';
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
const initialFundParams: FundParams = { query: '', sort: 'comments', order: 'desc', posts: '', page: 1, pageSize: 30 };
const initialSearchParams: PostParams = { query: '', fund: '', from: '', to: '', sort: 'newest', content: 'all', page: 1, pageSize: 30 };
const initialPanelParams: PostParams = { query: '', fund: '', from: '', to: '', sort: 'newest', content: 'all', page: 1, pageSize: 20 };
const initialSyncForm: SyncForm = { mode: 'latest', scope: 'all', maxPages: 3, fetchDetails: true, refreshFunds: false };
const urlFund = fundFromUrl();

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

  const [selectedCode, setSelectedCode] = useState<string | null>(urlFund);
  const [panelFund, setPanelFund] = useState<Fund | null>(null);
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelError, setPanelError] = useState('');
  // 带 ?fund= 直接打开时，评论查询从一开始就指向这只基金。
  const [panelParams, setPanelParams] = useState<PostParams>(urlFund ? { ...initialPanelParams, fund: urlFund } : initialPanelParams);
  const [panelDraft, setPanelDraft] = useState<PostParams>(urlFund ? { ...initialPanelParams, fund: urlFund } : initialPanelParams);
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

  const fundsGuard = useRequestGuard();
  const searchGuard = useRequestGuard();
  const panelGuard = useRequestGuard();
  const postsGuard = useRequestGuard();
  const detailGuard = useRequestGuard();
  const wasRunning = useRef(false);
  const autoSelected = useRef(false);

  const activeRun = overview?.activeRun;
  const activeRunId = activeRun?.id;
  const activePostId = pinnedPostId ?? expandedPostId;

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
    if (!selectedCode) { setPanelFund(null); setPanelError(''); return; }
    const id = panelGuard.begin();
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
    if (!panelParams.fund) { setPanelPosts(emptyPosts); return; }
    const id = postsGuard.begin();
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
    autoSelected.current = true; // 用户手动选过或关过面板后，不再自动选中第一只基金
    setExpandedPostId(null);
    setPinnedPostId(null);
    setReplyPage(1);
    setPanelFund(null);
    setPanelError('');
    setPanelPosts(emptyPosts);
    setPanelParams(code ? { ...initialPanelParams, fund: code } : initialPanelParams);
    setPanelDraft(code ? { ...initialPanelParams, fund: code } : initialPanelParams);
    setSelectedCode(code);
    syncUrl(code);
  }, [selectedCode]);

  // 首次进入默认选中列表第一只基金，右侧立即有内容可看。
  useEffect(() => {
    if (autoSelected.current || selectedCode || fundsLoading || !funds.items.length) return;
    autoSelected.current = true;
    // 窄屏面板是全屏抽屉，自动选中会直接盖住列表，所以只在宽屏生效。
    if (window.matchMedia('(max-width: 1100px)').matches) return;
    selectFund(funds.items[0].code);
  }, [funds, fundsLoading, selectedCode, selectFund]);

  useEffect(() => {
    if (!activePostId) { setPostDetail(null); return; }
    const id = detailGuard.begin();
    setDetailLoading(true);
    api<PostDetail>('/api/posts/' + activePostId + '?replyPage=' + replyPage)
      .then((data) => { if (detailGuard.isCurrent(id)) setPostDetail(data); })
      .catch((error) => { if (detailGuard.isCurrent(id)) setToast(errorMessage(error)); })
      .finally(() => { if (detailGuard.isCurrent(id)) setDetailLoading(false); });
  }, [activePostId, replyPage, detailGuard]);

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
    if (code !== selectedCode) {
      setPanelFund(null);
      setPanelError('');
      setPanelPosts(emptyPosts);
      setPanelParams({ ...initialPanelParams, fund: code });
      setPanelDraft({ ...initialPanelParams, fund: code });
      setSelectedCode(code);
      syncUrl(code);
    }
    setExpandedPostId(null);
    setReplyPage(1);
    setPinnedPostId(post.post_id);
  }, [selectedCode]);

  const refreshPost = useCallback(async () => {
    if (!activePostId) return;
    setRefreshingPost(true);
    try {
      const result = await api<{ newReplies: number }>('/api/posts/' + activePostId + '/refresh', { method: 'POST' });
      setPostDetail(await api<PostDetail>('/api/posts/' + activePostId + '?replyPage=' + replyPage));
      await Promise.all([loadPanelPosts(), loadSearchPosts(), loadPanelFund(), loadFunds(), loadOverview()]);
      setToast('正文与回复已更新，新增 ' + result.newReplies + ' 条本地回复记录。');
    } catch (error) {
      setToast(errorMessage(error));
    } finally {
      setRefreshingPost(false);
    }
  }, [activePostId, replyPage, loadPanelPosts, loadSearchPosts, loadPanelFund, loadFunds, loadOverview]);

  const openSync = useCallback((mode: SyncForm['mode'] = 'latest') => {
    setSyncForm({ mode, scope: selectedCode ? 'current' : 'all', maxPages: mode === 'backfill' ? 5 : 3, fetchDetails: true, refreshFunds: false });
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
        fetchDetails: syncForm.fetchDetails,
        refreshFunds: syncForm.mode !== 'funds' && syncForm.refreshFunds,
        profileLimit: syncForm.mode === 'funds' ? 100000 : 0,
      };
      await api('/api/sync', { method: 'POST', body: JSON.stringify(body) });
      setSyncOpen(false);
      setToast('采集任务已开始，可继续浏览本地数据。');
      await loadOverview();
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
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (syncOpen) setSyncOpen(false);
      else if (activePostId) { setPinnedPostId(null); setExpandedPostId(null); }
      else if (selectedCode && window.matchMedia('(max-width: 1100px)').matches) selectFund(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [syncOpen, activePostId, selectedCode, selectFund]);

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
    window.scrollTo({ top: 0 });
  }

  function applySearchFilters(next: PostParams) {
    setSearchDraft(next);
    setSearchParams({ ...next, page: 1 });
  }

  function changeSearchPage(page: number) {
    setSearchParams({ ...searchParams, page });
    window.scrollTo({ top: 0 });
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

  const progress = activeRun?.total_funds ? Math.min(100, Math.round((activeRun.processed_funds / activeRun.total_funds) * 100)) : 0;
  const visibleDetail = postDetail && postDetail.post_id === activePostId ? postDetail : null;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><Landmark size={18} aria-hidden="true" /><span>基金评论档案</span></div>
        <nav className="nav" aria-label="主导航">
          <button className={view === 'funds' ? 'active' : undefined} aria-current={view === 'funds' ? 'page' : undefined} onClick={() => setView('funds')}>基金列表</button>
          <button className={view === 'runs' ? 'active' : undefined} aria-current={view === 'runs' ? 'page' : undefined} onClick={() => { setView('runs'); loadRuns(); }}>采集记录</button>
        </nav>
        <div className="topbar-right">
          <span className="topbar-note">本地 SQLite · 数据仅在这台设备</span>
          <button className="btn btn-primary" onClick={() => openSync()} disabled={Boolean(activeRun)}>
            <RefreshCw size={14} />{activeRun ? '采集中…' : '手动更新'}
          </button>
        </div>
      </header>

      <section className="page-head">
        <div>
          <h1>{view === 'funds' ? '基金列表' : '采集记录'}</h1>
          <p>
            {view === 'funds'
              ? '最新规模严格大于 10 亿元的公募基金单一份额；点击任一行，右侧显示该基金的评论明细。'
              : '每次任务的范围、增量与错误；失败不会丢失断点。'}
          </p>
        </div>
        <div className="kpis">
          <Kpi label="基金" value={formatInteger(overview?.funds)} note={formatInteger(overview?.fundsWithPosts) + ' 只有评论'} />
          <Kpi label="主题记录" value={formatInteger(overview?.posts)} note={formatInteger(overview?.detailedPosts) + ' 条已抓正文'} />
          <Kpi label="回复记录" value={formatInteger(overview?.replies)} note="去重追加" />
          <Kpi label="最新发帖" value={datePart(overview?.latestPostAt)} note={timePart(overview?.latestPostAt) || '等待首次采集'} />
        </div>
      </section>

      {activeRun && (
        <div className="run-banner" aria-live="polite">
          <span className="status active">运行中</span>
          <strong>{modeLabel(activeRun.mode)} · {activeRun.scope === 'all' ? '全部基金' : activeRun.scope}</strong>
          <span className="run-message">{activeRun.message}</span>
          <div className="run-progress" aria-hidden="true"><span style={{ width: progress + '%' }} /></div>
          <span className="num run-count">{activeRun.processed_funds} / {activeRun.total_funds || '—'}</span>
          <button className="btn btn-sm" onClick={() => cancelRun(activeRun.id)}><Square size={12} />停止</button>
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
                    {/* 表头可以切出任意“字段 + 方向”的组合，这里必须全部列出，否则下拉框会回退显示第一项。 */}
                    <option value="comments_desc">本地评论 多→少</option>
                    <option value="comments_asc">本地评论 少→多</option>
                    <option value="recent_desc">最近评论 新→旧</option>
                    <option value="recent_asc">最近评论 旧→新</option>
                    <option value="scale_desc">规模 大→小</option>
                    <option value="scale_asc">规模 小→大</option>
                    <option value="code_asc">代码 升序</option>
                    <option value="code_desc">代码 降序</option>
                    <option value="name_asc">名称 升序</option>
                    <option value="name_desc">名称 降序</option>
                  </select>
                </>
              ) : (
                <>
                  <form className="search" onSubmit={(event) => { event.preventDefault(); applySearchFilters(searchDraft); }}>
                    <Search size={14} aria-hidden="true" />
                    <input value={searchDraft.query} onChange={(event) => setSearchDraft({ ...searchDraft, query: event.target.value })} placeholder="搜索全库评论的标题、正文或作者" aria-label="搜索全库评论" />
                  </form>
                  <span className="toolbar-break" aria-hidden="true" />
                  <select className="select" aria-label="评论排序" value={searchDraft.sort} onChange={(event) => applySearchFilters({ ...searchDraft, sort: event.target.value })}>
                    <option value="newest">最新发帖</option>
                    <option value="oldest">最早发帖</option>
                    <option value="replies">回复最多</option>
                  </select>
                  <select className="select" aria-label="正文状态" value={searchDraft.content} onChange={(event) => applySearchFilters({ ...searchDraft, content: event.target.value })}>
                    <option value="all">全部记录</option>
                    <option value="ready">已抓正文</option>
                    <option value="pending">仅有列表</option>
                  </select>
                  <input className="input date" type="date" value={searchDraft.from} onChange={(event) => applySearchFilters({ ...searchDraft, from: event.target.value })} aria-label="开始日期" />
                  <input className="input date" type="date" value={searchDraft.to} onChange={(event) => applySearchFilters({ ...searchDraft, to: event.target.value })} aria-label="结束日期" />
                  <button className="btn btn-sm" onClick={() => applySearchFilters(searchDraft)}>查询</button>
                  <button className="btn btn-sm btn-link" onClick={() => applySearchFilters(initialSearchParams)}>重置</button>
                </>
              )}
            </div>

            {scope === 'funds' ? (
              fundsError ? (
                <ErrorState message={fundsError} onRetry={loadFunds} />
              ) : (
                <>
                  <div className="table-wrap" aria-busy={fundsLoading}>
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
                    {!fundsLoading && !funds.items.length && <EmptyState title="没有匹配的基金" text="可清除搜索词，或取消“仅看有评论”。" />}
                  </div>
                  <Pager page={funds.page} pageSize={funds.pageSize} total={funds.total} unit="只基金" onChange={changeFundPage} />
                </>
              )
            ) : searchError ? (
              <ErrorState message={searchError} onRetry={loadSearchPosts} />
            ) : (
              <>
                <div className="table-wrap" aria-busy={searchLoading}>
                  {searchPosts.items.length > 0 && <PostSearchTable posts={searchPosts.items} activePostId={activePostId} onOpen={openSearchPost} />}
                  {searchLoading && <LoadingState text="正在读取评论…" />}
                  {!searchLoading && !searchPosts.items.length && <EmptyState title="没有匹配的评论" text="可放宽关键词、日期或正文状态。" />}
                </div>
                <Pager page={searchPosts.page} pageSize={searchPosts.pageSize} total={searchPosts.total} unit="条评论" onChange={changeSearchPage} />
              </>
            )}
          </section>

          {selectedCode && <button className="panel-backdrop" aria-label="关闭面板" onClick={() => selectFund(null)} />}
          <FundPanel
            open={Boolean(selectedCode)}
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
            syncDisabled={Boolean(activeRun)}
            onClose={() => selectFund(null)}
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
          />
        </main>
      ) : (
        <main className="runs-pane">
          <div className="toolbar">
            <span className="toolbar-note">最近 {runs.length} 次任务</span>
            <button className="btn btn-sm btn-primary" onClick={() => openSync()} disabled={Boolean(activeRun)}><Play size={12} />新建任务</button>
          </div>
          {runs.length ? (
            <div className="table-wrap"><RunsTable runs={runs} /></div>
          ) : (
            <EmptyState title="还没有采集记录" text="先更新基金名单，再追加最新评论或续传历史。" />
          )}
        </main>
      )}

      <footer className="footnote">
        <p><b>口径说明</b> 规模采用天天基金最新净资产原值，严格大于 10 亿元；A/C 等份额分别归档，不合并。“源站列表标记”不等于已全部入库。</p>
        <p>数据来源：天天基金 / 东方财富基金吧公开页面。社区内容仅代表作者观点，不构成投资建议。</p>
      </footer>

      {syncOpen && (
        <SyncModal
          form={syncForm}
          activeFundCode={selectedCode}
          submitting={syncSubmitting}
          runActive={Boolean(activeRun)}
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
