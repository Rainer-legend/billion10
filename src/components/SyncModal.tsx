import type { FormEvent } from 'react';
import { Play, X } from 'lucide-react';

export interface SyncForm {
  mode: 'latest' | 'backfill' | 'funds' | 'repair';
  scope: 'all' | 'current';
  maxPages: number;
  maxPosts: number;
  fetchDetails: boolean;
  refreshFunds: boolean;
}

interface SyncModalProps {
  form: SyncForm;
  activeFundCode: string | null;
  submitting: boolean;
  commentSource: 'unconfigured' | 'online' | 'offline';
  repairCount?: number;
  onChange: (form: SyncForm) => void;
  onClose: () => void;
  onSubmit: (event: FormEvent) => void;
}

const MODES = [
  ['latest', '追加最新', '从第一页向后读取，遇到已保存记录后停止'],
  ['backfill', '续传历史', '从每只基金保存的页码继续向更早历史回填'],
  ['repair', '补采原帖', '按主题去重，只补采验证页、空正文和仅有列表的原帖'],
  ['funds', '更新基金名单', '重新筛选规模大于 10 亿元的基金并补齐档案'],
] as const;

export function SyncModal({ form, activeFundCode, submitting, commentSource, repairCount, onChange, onClose, onSubmit }: SyncModalProps) {
  const missingSource = form.mode !== 'funds' && commentSource === 'unconfigured';
  const repair = form.mode === 'repair';
  const currentDisabled = form.mode !== 'funds' && form.scope === 'current' && !activeFundCode;
  return (
    <div className="modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="sync-title">
        <header className="modal-head">
          <div>
            <h2 id="sync-title">新建采集任务</h2>
            <p>{commentSource === 'offline' ? '使用本地授权导出文件，缺失内容会标为异常。' : '遇到限流或验证会暂停，保留原有正文。'}</p>
          </div>
          <button className="icon-button" autoFocus onClick={onClose} aria-label="关闭"><X size={18} /></button>
        </header>

        <form className="modal-body" onSubmit={onSubmit}>
          <fieldset className="mode-list">
            <legend>任务类型</legend>
            {MODES.map(([value, title, text]) => (
              <label key={value} className={form.mode === value ? 'mode-option chosen' : 'mode-option'}>
                <input
                  type="radio"
                  name="mode"
                  value={value}
                  checked={form.mode === value}
                  onChange={() => onChange({ ...form, mode: value, maxPages: value === 'backfill' ? 5 : 3 })}
                />
                <span><strong>{title}</strong><small>{text}</small></span>
              </label>
            ))}
          </fieldset>

          {form.mode !== 'funds' && (
            <>
              <div className="form-grid">
                <label>
                  采集范围
                  <select className="select" value={form.scope} onChange={(event) => onChange({ ...form, scope: event.target.value as SyncForm['scope'] })}>
                    <option value="all">全部符合条件的基金</option>
                    <option value="current" disabled={!activeFundCode}>当前基金 {activeFundCode || '（未选择）'}</option>
                  </select>
                </label>
                {repair ? <label>
                  最多补采主题数
                  <input className="input" type="number" required min={1} max={500} value={form.maxPosts}
                    onChange={(event) => onChange({ ...form, maxPosts: Number(event.target.value) })} />
                </label> : <label>
                  每只基金最多页数
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={form.mode === 'backfill' ? 100 : 20}
                    value={form.maxPages}
                    onChange={(event) => onChange({ ...form, maxPages: Number(event.target.value) })}
                  />
                </label>}
              </div>
              {repair ? <p className="sync-note">当前范围待补采 {repairCount ?? '—'} 条。只补原帖正文，保留历史回复和翻页断点。</p> : <>
              <label className="check-row">
                <input type="checkbox" checked={form.fetchDetails} onChange={(event) => onChange({ ...form, fetchDetails: event.target.checked })} />
                <span><strong>同时采集原帖正文</strong><small>关闭时只保存标题和列表信息。所有任务都跳过回复。</small></span>
              </label>
              <label className="check-row">
                <input type="checkbox" checked={form.refreshFunds} onChange={(event) => onChange({ ...form, refreshFunds: event.target.checked })} />
                <span><strong>先更新基金规模名单</strong><small>适合季度披露后使用，会明显增加本次任务时间。</small></span>
              </label>
              </>}
            </>
          )}
          {missingSource && <p className="sync-note error-text" role="status">未配置获授权的评论数据源，暂不能采集评论。可先核对存量或更新基金名单。</p>}
          {form.mode === 'funds' && <p className="sync-note">{commentSource === 'offline' ? '核验文件中的基金档案。' : '将对照全市场代码表逐只核验规模和报告期，首次可能耗时数小时。'}更新已核实的档案，保留历史帖子。</p>}

          <div className="modal-actions">
            <button type="button" className="btn" onClick={onClose}>取消</button>
            <button type="submit" className="btn btn-primary" disabled={submitting || currentDisabled || missingSource || (repair && repairCount === 0)}>
              <Play size={14} />{submitting ? '正在创建…' : repair ? '开始补采' : '开始采集'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
