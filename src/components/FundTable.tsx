import type { MouseEvent } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { Fund } from '../lib/api';
import { crawlStatus, datePart, formatInteger, formatYi } from '../lib/format';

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
          <th className="num"><SortHeader label="最新规模（亿元）" shortLabel="规模(亿)" active={sort === 'scale'} order={order} onClick={() => onSort('scale')} /></th>
          <th className="num"><SortHeader label="本地评论" active={sort === 'comments'} order={order} onClick={() => onSort('comments')} /></th>
          <th><SortHeader label="最近评论" active={sort === 'recent'} order={order} onClick={() => onSort('recent')} /></th>
          <th>历史采集</th>
        </tr>
      </thead>
      <tbody>
        {funds.map((fund) => {
          const selected = fund.code === selectedCode;
          const status = crawlStatus(fund);
          return (
            <tr key={fund.code} className={selected ? 'selected' : undefined} onClick={() => onSelect(fund)}>
              <td className="code">{fund.code}</td>
              <td>
                <div className="cell-flex">
                  <button
                    className="cell-button"
                    title={fund.name}
                    aria-current={selected ? 'true' : undefined}
                    onClick={(event) => select(fund, event)}
                  >
                    {fund.name}
                  </button>
                </div>
              </td>
              <td className="num">{formatYi(fund.scale_yuan)}</td>
              <td className="num"><span className={fund.post_count ? 'count' : 'count zero'}>{formatInteger(fund.post_count)}</span></td>
              <td className="num muted">{datePart(fund.latest_post_at)}</td>
              <td><span className={'status ' + status.tone} title={fund.last_error || undefined}>{status.label}</span></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function SortHeader({ label, shortLabel, active, order, onClick }: { label: string; shortLabel?: string; active: boolean; order: string; onClick: () => void }) {
  return (
    <button className={active ? 'th-sort active' : 'th-sort'} onClick={onClick} aria-label={'按' + label + '排序'}>
      {shortLabel ? <><span className="label-full">{label}</span><span className="label-short">{shortLabel}</span></> : label}
      {active && (order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
    </button>
  );
}
