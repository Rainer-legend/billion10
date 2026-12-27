import type { MouseEvent } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Fund } from '../lib/api';
import { datePart, formatInteger, formatYi } from '../lib/format';

const monthlyFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const returnFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const collectionDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' });

interface FundTableProps {
  funds: Fund[];
  selectedCode: string | null;
  sort: string;
  order: string;
  onSort: (sort: string) => void;
  onSelect: (fund: Fund) => void;
}

export function FundTable({ funds, selectedCode, sort, order, onSort, onSelect }: FundTableProps) {
  const select = (fund: Fund, event: MouseEvent) => {
    event.stopPropagation();
    onSelect(fund);
  };
  return (
    <table className="table fund-table">
      <thead>
        <tr>
          <th><SortHeader label="代码" active={sort === 'code'} order={order} onClick={() => onSort('code')} /></th>
          <th>基金名称</th>
          <th className="num"><SortHeader label="最新规模（亿元）" active={sort === 'scale'} order={order} onClick={() => onSort('scale')} /></th>
          <th className="num" title="天天基金各份额截至净值日的近一年涨跌幅">
            <SortHeader label="近一年收益率" active={sort === 'annual'} order={order} onClick={() => onSort('annual')} />
          </th>
          <th className="num"><SortHeader label="已采评论" active={sort === 'comments'} order={order} onClick={() => onSort('comments')} /></th>
          <th className="num" title="已采主题帖数 ÷ 有发帖的月份数，排除社区规则帖、无日期记录和回复">
            <SortHeader label="月均发帖" active={sort === 'monthly'} order={order} onClick={() => onSort('monthly')} />
          </th>
          <th className="num"><SortHeader label="最近评论" active={sort === 'recent'} order={order} onClick={() => onSort('recent')} /></th>
          <th className="num">最新采集日期</th>
        </tr>
      </thead>
      <tbody>
        {funds.map((fund) => {
          const selected = fund.code === selectedCode;
          const syncedAt = fund.last_synced_at ? Date.parse(fund.last_synced_at) : NaN;
          const collected = Number.isFinite(syncedAt) ? collectionDate.format(syncedAt) : '—';
          const annual = fund.return_1y;
          return (
            <tr key={fund.code} className={selected ? 'selected' : undefined} onClick={() => onSelect(fund)}>
              <td className="code">{fund.code}</td>
              <td>
                <span className="code compact-code">{fund.code}</span>
                <div className="cell-flex">
                  <button
                    className="cell-button"
                    title={fund.name}
                    aria-haspopup="dialog"
                    aria-current={selected ? 'true' : undefined}
                    onClick={(event) => select(fund, event)}
                  >
                    {fund.name}
                  </button>
                </div>
                <span className="compact-scale">{formatYi(fund.scale_yuan)} 亿元</span>
                <span className="compact-collected">采集 {collected}</span>
              </td>
              <td className="num">{formatYi(fund.scale_yuan)}</td>
              <td className="num" title={fund.return_1y_date ? '净值日期 ' + fund.return_1y_date : '暂无近一年收益率'}>
                {annual == null ? '—' : (
                  <span className={annual > 0 ? 'return-up' : annual < 0 ? 'return-down' : undefined}>
                    {returnFormat.format(annual)}%
                  </span>
                )}
                {fund.return_1y_date && <small className="compact-nav-date">{fund.return_1y_date}</small>}
              </td>
              <td className="num">
                <button
                  className={fund.post_count ? 'count' : 'count zero'}
                  aria-label={fund.name + '，查看已采评论 ' + formatInteger(fund.post_count) + ' 条'}
                  aria-haspopup="dialog"
                  onClick={(event) => select(fund, event)}
                >
                  {formatInteger(fund.post_count)}
                </button>
              </td>
              <td className="num" title={fund.monthly_posts == null ? '暂无可统计的帖子' : `${formatInteger(fund.dated_posts)} 帖 ÷ ${formatInteger(fund.active_months)} 个有发帖的月份`}>
                {fund.monthly_posts == null ? '—' : monthlyFormat.format(fund.monthly_posts)}
              </td>
              <td className="num muted">{datePart(fund.latest_post_at)}</td>
              <td className="num" title={fund.last_error || undefined}>{collected}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function SortHeader({ label, active, order, onClick }: { label: string; active: boolean; order: string; onClick: () => void }) {
  return (
    <button className={active ? 'th-sort active' : 'th-sort'} onClick={onClick} aria-label={'按' + label + '排序'}>
      {label}
      {active && (order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );
}
