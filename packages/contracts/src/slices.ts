import { queryRole } from './roles/index.js';
import { channel, type DiscoveryLens } from './domain.js';
const channels = {
  forum: '论坛',
  marketplace: '交易平台',
  official: '官方',
  community: '社区',
  publication: '出版物',
};
const queries = {
  explicit_buyer: '明确买方',
  pain: '痛点',
  supply_change: '供给变化',
  free_alternative: '免费替代',
  competition: '竞争',
  counterevidence: '反证',
  calendar: '日历节点',
  recent_trend: '近期热点',
};
export function surferSlice(index: number, count: number, lens: DiscoveryLens = 'demand') {
  const roles =
    lens === 'trend'
      ? ([
          'recent_trend',
          'explicit_buyer',
          'competition',
          'free_alternative',
          'counterevidence',
        ] as const)
      : queryRole.options.filter((q) => q !== 'recent_trend' || lens === 'combined');
  const grid = channel.options.flatMap((c) => roles.map((q) => ({ channel: c, query_role: q })));
  const cells = grid.filter((_, i) => i % count === index);
  if (!cells.length) cells.push(grid[index % grid.length]!);
  return {
    cells,
    channels: [...new Set(cells.map((c) => c.channel))],
    query_roles: [...new Set(cells.map((c) => c.query_role))],
  };
}
export function assignment(index: number, count: number, lens?: DiscoveryLens) {
  const { cells } = surferSlice(index, count, lens);
  const examples = cells
    .slice(0, 2)
    .map((c) => channels[c.channel] + ' · ' + queries[c.query_role])
    .join('、');
  return cells.length > 2 ? examples + '等 ' + cells.length + ' 格' : examples;
}
