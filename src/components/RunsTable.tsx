import type { SyncRun } from '../lib/api';
import { formatLocalTime, modeLabel, runStatusLabel, runStatusTone } from '../lib/format';

export function RunsTable({ runs }: { runs: SyncRun[] }) {
  return (
    <table className="table static runs-table">
      <thead>
        <tr>
          <th>编号</th>
          <th>任务类型</th>
          <th>状态</th>
          <th>进度说明</th>
          <th className="num">处理进度</th>
          <th className="num">新主题</th>
          <th className="num">新回复</th>
          <th className="num">错误</th>
          <th>开始 / 结束</th>
        </tr>
      </thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.id}>
            <td className="code">#{String(run.id).padStart(4, '0')}</td>
            <td>
              {modeLabel(run.mode)}
              <small className="block">{run.scope === 'all' ? '全部基金' : run.scope}</small>
            </td>
            <td><span className={'status ' + runStatusTone(run.status)}>{runStatusLabel(run.status)}</span></td>
            <td className="wrap">
              {run.message || '—'}
              {run.last_error && <small className="block error-text">{run.last_error}</small>}
            </td>
            <td className="num">{run.processed_funds}/{run.total_funds}{run.mode === 'repair' ? ' 条' : ' 只'}</td>
            <td className="num">{run.new_posts}</td>
            <td className="num">{run.new_replies}</td>
            <td className="num">{run.error_count ? <span className="error-text">{run.error_count}</span> : 0}</td>
            <td className="num muted">
              {formatLocalTime(run.started_at)}
              <small className="block">{run.finished_at ? formatLocalTime(run.finished_at) : '尚未结束'}</small>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
