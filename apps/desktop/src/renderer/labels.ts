import { decisionLabels, role, reasoningLevel, stage, type Run } from '@radar/contracts';

export type Tone = 'green' | 'amber' | 'red' | 'gray' | 'blue' | 'muted';

export type StageId = keyof Run['stages'];
const stageLabels: Record<StageId, string> = {
  surfing: '冲浪',
  roundtable: '圆桌',
  'blind-review': '盲审',
  digesting: '整理',
  'launch-research': '落地',
  'awaiting-decision': '决策',
};
export const STAGES = stage.options.map((id) => ({ id, label: stageLabels[id] }));

export const ROLE_LABELS: Record<string, string> = {
  surfer: '冲浪员',
  host: '主持人',
  reviewer: '审查员',
  editor: '整理员',
  researcher: '落地员',
};
export const ROLE_ORDER = role.options;
export const MODEL_OPTIONS = ['gpt-6.2-sol', 'gpt-6.2-astra'];
export const REASONING_OPTIONS = reasoningLevel.options;

export const COVERAGE_LABELS = {
  sources: '独立来源',
  channels: '渠道',
  buyers: '买方证据',
  counterevidence: '反证',
} as const;
export type CoverageKey = keyof typeof COVERAGE_LABELS;
export const COVERAGE_KEYS = Object.keys(COVERAGE_LABELS) as CoverageKey[];

/** Opportunity status is a free label from the backend; known values get a colour. */
export function opportunityTone(status: string): { tone: Tone; hollow?: boolean; badge?: string } {
  if (status === '新发现') return { tone: 'blue', badge: '新' };
  if (status === '待决策') return { tone: 'blue' };
  if (/中$/.test(status)) return { tone: 'amber' };
  if (status === '证据不足') return { tone: 'gray', hollow: true };
  if (status === decisionLabels.abandon.status || status === '失败') return { tone: 'red' };
  if (status === decisionLabels.approve.status) return { tone: 'green' };
  if (status === decisionLabels.pause.status) return { tone: 'gray', hollow: true };
  return { tone: 'gray' };
}

type Assessment = Run['evidence'][number]['assessment'];
export type VerifyBucket =
  'matched' | 'human' | 'snippet' | 'login' | 'unreachable' | 'mismatch' | 'pending';

export const VERIFY_LABELS: Record<VerifyBucket, { label: string; tone: Tone }> = {
  matched: { label: '摘录已核对', tone: 'green' },
  human: { label: '人工确认', tone: 'blue' },
  snippet: { label: '仅搜索摘要', tone: 'amber' },
  login: { label: '需登录', tone: 'gray' },
  unreachable: { label: '不可达', tone: 'gray' },
  mismatch: { label: '摘录不符', tone: 'red' },
  pending: { label: '已提交·待核验', tone: 'muted' },
};
export const VERIFY_ORDER: VerifyBucket[] = [
  'matched',
  'human',
  'snippet',
  'login',
  'unreachable',
  'mismatch',
  'pending',
];

/** Collapse the multi-dimensional L0–L4 assessment into one display bucket. */
export function verifyBucket(a: Assessment): VerifyBucket {
  if (a.quote_match_status === 'quote_mismatch') return 'mismatch';
  if (a.capture_status === 'human_confirmed') return 'human';
  if (a.capture_status === 'login_required') return 'login';
  if (a.capture_status === 'unreachable') return 'unreachable';
  if (a.capture_status === 'search_snippet_only') return 'snippet';
  if (a.capture_status === 'captured' && a.quote_match_status === 'matched') return 'matched';
  return 'pending';
}

export const CLAIM_STATUS: Record<string, { label: string; tone: Tone }> = {
  corroborated: { label: '交叉支持', tone: 'green' },
  source_statement_checked: { label: '来源陈述已核对', tone: 'green' },
  inferred: { label: '推断', tone: 'amber' },
  disputed: { label: '争议', tone: 'red' },
  unknown: { label: '未知', tone: 'gray' },
};

export const NUMBER_KIND: Record<string, { label: string; tone: Tone }> = {
  observed: { label: '观测', tone: 'green' },
  scenario: { label: '情景', tone: 'amber' },
  empirical_estimate: { label: '经验估计', tone: 'blue' },
  unavailable: { label: '不可得', tone: 'gray' },
};

export const PROBE_RESULT: Record<string, { label: string; tone: Tone }> = {
  pass: { label: '通过', tone: 'green' },
  passed: { label: '通过', tone: 'green' },
  partial: { label: '部分通过', tone: 'amber' },
  fail: { label: '未通过', tone: 'red' },
  failed: { label: '未通过', tone: 'red' },
  not_tested: { label: '未测试', tone: 'gray' },
  unavailable: { label: '未提供', tone: 'gray' },
};

/** Real probe check ids → display names. Mock reports already use display names. */
export const PROBE_NAMES: Record<string, string> = {
  schema: '协议版本一致',
  inventory: '继承配置已隔离',
  tool_surface: '工具面已最小化',
  temp_exposure: '%TEMP% 可读（已知）',
  review_scope: '盲审读取范围',
  turn: '探针会话可启动',
  write: '命令写隔离（纵深防御）',
  snapshot: '快照可读',
  private: '命令读隔离（私人文件）（纵深防御）',
  network: '命令网络隔离（纵深防御）',
  submit: '提交通道（MCP）',
  search: '网页搜索可用',
};

export const PRICE_KINDS = [
  { value: 'offer', label: '报价' },
  { value: 'budget', label: '预算' },
  { value: 'transaction', label: '成交' },
  { value: 'unknown', label: '未知' },
] as const;

/** Fallback wording when the backend logs a bare event type instead of a sentence. */
const EVENT_TEXT: Record<string, string> = {
  RunCreated: '创建运行',
  TaskOpened: '新增人工补料待办',
  MaterialSubmitted: '人工材料已提交',
  EvidenceSubmitted: '收到一条证据提交',
  GapReported: '冲浪员报告了一个缺口',
  FinishRequested: '冲浪员申请完成',
  StageChanged: '阶段状态变化',
  SnapshotFrozen: '冻结证据快照',
  ReviewRevealed: '盲审揭盲',
  DecisionRecorded: '登记决策',
};
export const logText = (message: string) => EVENT_TEXT[message] ?? message;

const BEIJING = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BEIJING,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const clockSeconds = new Intl.DateTimeFormat('zh-CN', {
  timeZone: BEIJING,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: BEIJING });

export const formatClock = (iso: string) => clock.format(new Date(iso));
export const formatClockSeconds = (iso: string) => clockSeconds.format(new Date(iso));

export function formatDue(iso: string, now = Date.now()) {
  const due = dayKey.format(new Date(iso));
  const today = dayKey.format(new Date(now));
  const tomorrow = dayKey.format(new Date(now + 86_400_000));
  if (due === today) return `今天 ${formatClock(iso)}`;
  if (due === tomorrow) return `明天 ${formatClock(iso)}`;
  return `${due} ${formatClock(iso)}`;
}

export function formatRelative(iso: string, now = Date.now()) {
  const minutes = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const days = Math.round(minutes / 1440);
  if (days < 1) return `${Math.round(minutes / 60)} 小时前`;
  if (days === 1) return '昨天';
  return `${days} 天前`;
}

export function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
