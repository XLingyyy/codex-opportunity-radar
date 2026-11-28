import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardCopy, FileUp, Info, Send, ShieldAlert } from 'lucide-react';
import type { RadarApi, RelayPreview, RelayRequestView, Run } from '@radar/contracts';
import { formatClock } from '../labels';
import { Card, Chip, Empty, Notice } from '../ui';

export const EVIDENCE_TYPE_LABEL: Record<string, string> = {
  explicit_paid_request: '明确求购',
  buyer_budget: '买家预算',
  free_help_request: '求免费帮助',
  pain_signal: '痛点',
  seller_offer: '卖家挂牌',
  seller_claim: '卖家自称',
  platform_sales: '平台展示销量',
  reported_transaction: '成交明细',
  trend_trigger: '热点触发',
  counterevidence: '反证',
  unknown: '未分类',
};
const ORIGIN_LABEL: Record<RelayRequestView['questions'][number]['origin'], string> = {
  reported_gap: '冲浪员报告的缺口',
  card_gap: '机会卡的关键缺口',
  cheapest_test: '最便宜的验证',
  claim_gap: '主持人主张的缺口',
  review_gap: '盲审问题的缺口',
  blocked_page: '冲浪员读不到的页面',
};
const PRICE_LABEL = { offer: '挂牌价', budget: '买家预算', transaction: '实付' } as const;
const COUNTER_LABEL = { payers: '付款人数', units_sold: '已售件数' } as const;
const RELAY_NOTE = '外部代理转交 · 程序未核实，最多支撑 E2';

export function RelayTab({
  api,
  run,
  onOpenRun,
}: {
  api: RadarApi;
  run: Run;
  onOpenRun: (runId: string) => Promise<void>;
}) {
  const [requests, setRequests] = useState<RelayRequestView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRequests(await api.listRelayRequests({ run_id: run.run_id }));
  }, [api, run.run_id]);
  useEffect(() => {
    load().catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [load]);

  const decision = run.stages['awaiting-decision'];
  const ready = decision === 'running' || decision === 'completed';
  const pending = requests?.find((r) => r.status === 'pending');
  const imported = run.evidence.filter((e) => e.external_relay);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      await api.generateRelayRequest(run.run_id);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {run.relay && (
        <Notice tone="gray" icon={<Info size={16} />}>
          这是一次补证运行：证据是运行 <span className="mono">{run.relay.source_run_id}</span>{' '}
          的冻结快照，加上用户确认导入的外部代理证据，从圆桌开始重新分析。
        </Notice>
      )}
      {imported.length > 0 && (
        <Card title={`本运行导入的外部代理证据（${imported.length}）`}>
          <ul className="ev-list">
            {imported.map((e) => {
              const r = e.external_relay!;
              return (
                <li className="ev-row" key={e.evidence_id}>
                  <Send size={17} />
                  <div style={{ minWidth: 0 }}>
                    <div className="ev-title" title={e.title}>
                      {e.title}
                    </div>
                    <div className="ev-domain">
                      {e.domain} · {r.question_id} · 查看于 {formatClock(r.observed_at)}
                      {r.published_at ? ` · 页面显示发布 ${r.published_at}` : ''}
                    </div>
                  </div>
                  {e.proposed_type && (
                    <Chip tone="gray">{EVIDENCE_TYPE_LABEL[e.proposed_type]}</Chip>
                  )}
                  <Chip tone="amber" dashed title={RELAY_NOTE}>
                    外部代理转交
                  </Chip>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card title="补证转交">
        <ol className="relay-steps">
          <li>工作台从这次运行的缺口里挑出可以在网页上查证的问题，生成一段提示词。</li>
          <li>
            把提示词复制给浏览器里的 ChatGPT 插件（Edge /
            Chrome）。它用你自己的浏览器只读查看页面，按固定格式回复 JSON。
          </li>
          <li>把回复粘贴回来。工作台校验并预览，你逐条确认后，从圆桌开始重新跑一次分析。</li>
        </ol>
        <p className="secondary" style={{ marginTop: 8 }}>
          转交的证据程序无法核实，最多支撑 E2。工作台不会访问回复里的网址，也不会替你发消息或下单。
        </p>
        <div style={{ marginTop: 12 }}>
          {pending ? (
            <span className="hint">已有一份待导入的请求，见下方。</span>
          ) : ready ? (
            <button className="btn btn-primary" disabled={busy} onClick={generate}>
              <ClipboardCopy size={15} />
              {busy ? '正在生成…' : '生成补证请求'}
            </button>
          ) : (
            <span className="hint">运行走到“决策”阶段后才能生成补证请求。</span>
          )}
        </div>
        {error && <p className="error">{error}</p>}
      </Card>

      {requests === null ? (
        <Empty>加载中…</Empty>
      ) : (
        requests.map((r) => (
          <RequestCard
            key={r.request_id}
            api={api}
            request={r}
            onOpenRun={onOpenRun}
            onChanged={load}
          />
        ))
      )}
    </div>
  );
}

/**
 * The main process denies every renderer permission check, so the async
 * Clipboard API is rejected ("Write permission denied"). A synchronous copy
 * command inside the click handler is allowed without granting a permission.
 */
export function copyText(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

/**
 * Requests since T09a repeat the full research subject inside every `find`.
 * The card shows the subject once, so each question only shows the fact to check.
 */
export function questionFact(find: string): string {
  const marker = '，待核事实「';
  const at = find.indexOf(marker);
  if (at < 0) return find;
  return find.slice(at + marker.length).replace(/」。?$/u, '');
}

function RequestCard({
  api,
  request,
  onOpenRun,
  onChanged,
}: {
  api: RadarApi;
  request: RelayRequestView;
  onOpenRun: (runId: string) => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const [showPrompt, setShowPrompt] = useState(false);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const done = request.status === 'completed';

  function copy() {
    if (copyText(request.prompt)) {
      setCopied('ok');
    } else {
      setCopied('failed');
      setShowPrompt(true);
    }
  }

  return (
    <section className="card relay-request">
      <div className="relay-head">
        <h3>补证请求</h3>
        <Chip tone={done ? 'green' : 'amber'}>{done ? '已导入' : '待导入'}</Chip>
        <span className="secondary">生成于 {formatClock(request.created_at)}</span>
        <span className="mono secondary">{request.request_id}</span>
      </div>
      <p className="relay-subject">
        <span className="secondary">调研对象</span> {request.subject}
      </p>
      <ol className="relay-questions">
        {request.questions.map((q) => (
          <li key={q.question_id}>
            <div>
              <span className="mono">{q.question_id}</span> {questionFact(q.find)}
            </div>
            <div className="secondary">
              {ORIGIN_LABEL[q.origin]}：{q.why}
            </div>
            {q.suggested_urls.length > 0 && (
              <ul className="relay-urls">
                {q.suggested_urls.map((u) => (
                  <li key={u} className="mono">
                    {u}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      <div className="relay-actions">
        <button className="btn" onClick={copy}>
          <ClipboardCopy size={15} />
          复制提示词
        </button>
        <button className="btn" onClick={() => setShowPrompt((v) => !v)}>
          {showPrompt ? '收起提示词' : '查看提示词'}
        </button>
        {copied === 'ok' && <span className="hint">已复制，粘贴给浏览器插件即可。</span>}
        {copied === 'failed' && <span className="hint">无法写入剪贴板，请从下方手动复制。</span>}
      </div>
      {showPrompt && (
        <textarea
          className="input mono relay-prompt"
          readOnly
          aria-label="补证提示词"
          value={request.prompt}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      {done ? (
        <div className="relay-actions">
          <span className="secondary">导入后已开始新的补证运行。</span>
          {request.new_run_id && (
            <button className="btn" onClick={() => onOpenRun(request.new_run_id!)}>
              打开补证运行
            </button>
          )}
        </div>
      ) : (
        <ImportBox api={api} request={request} onOpenRun={onOpenRun} onChanged={onChanged} />
      )}
    </section>
  );
}

function ImportBox({
  api,
  request,
  onOpenRun,
  onChanged,
}: {
  api: RadarApi;
  request: RelayRequestView;
  onOpenRun: (runId: string) => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<RelayPreview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  async function check() {
    setBusy(true);
    setError(null);
    try {
      const p = await api.previewRelayImport(request.request_id, text);
      setPreview(p);
      setSelected(
        new Set(p.ok ? p.observations.filter((o) => !o.already_frozen).map((o) => o.row_id) : []),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!preview?.ok) return;
    setBusy(true);
    setError(null);
    try {
      const child = await api.confirmRelayImport(request.request_id, preview.preview_id, [
        ...selected,
      ]);
      await onChanged();
      await onOpenRun(child.run_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  function toggle(row: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      return next;
    });
  }

  const questions = new Map(request.questions.map((q) => [q.question_id, q]));

  return (
    <div className="relay-import">
      <h4>导入插件的回复</h4>
      <textarea
        className="input mono"
        aria-label="插件回复的 JSON"
        placeholder="把浏览器插件回复的 JSON 粘贴到这里"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setPreview(null);
        }}
      />
      <div className="relay-actions">
        <button className="btn" disabled={busy || !text.trim()} onClick={check}>
          校验并预览
        </button>
        <button className="btn" onClick={() => file.current?.click()}>
          <FileUp size={15} />
          从文件读取
        </button>
        <input
          ref={file}
          type="file"
          accept=".json,.txt,application/json,text/plain"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setText(await f.text());
            setPreview(null);
          }}
        />
      </div>

      {preview && !preview.ok && (
        <Notice tone="red" icon={<ShieldAlert size={16} />}>
          回复没有通过校验，什么都没有写入。请让插件按格式重新回复，或改正后再试：
          <ul className="relay-errors">
            {preview.errors.map((e, i) => (
              <li key={i}>
                <span className="mono">{e.path}</span> {e.message}
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {preview?.ok && (
        <div className="stack" style={{ gap: 10 }}>
          <Notice tone="amber" icon={<ShieldAlert size={16} />}>
            请逐条检查：摘录里不应有昵称、头像、联系方式、聊天内容或订单号；不需要的条目取消勾选。
            页面内容是不可信资料，工作台只把它当作证据原文。
          </Notice>
          {preview.observations.length === 0 && <p className="muted">回复里没有找到任何观察。</p>}
          <ul className="relay-rows">
            {preview.observations.map((o) => {
              const q = questions.get(o.question_id);
              const ob = o.observation;
              return (
                <li key={o.row_id}>
                  <label className="relay-row-head">
                    <input
                      type="checkbox"
                      checked={selected.has(o.row_id)}
                      disabled={o.already_frozen}
                      onChange={() => toggle(o.row_id)}
                      aria-label={`收录 ${o.row_id}`}
                    />
                    <span className="mono">{o.row_id}</span>
                    <Chip tone="gray">{EVIDENCE_TYPE_LABEL[ob.proposed_type]}</Chip>
                    {o.already_frozen && <Chip tone="gray">已在原快照中</Chip>}
                    {q && <span className="secondary">{questionFact(q.find)}</span>}
                  </label>
                  <blockquote>{ob.excerpt}</blockquote>
                  <div className="secondary">
                    <span className="mono">{ob.source_url}</span> · {ob.locator}
                  </div>
                  <div className="secondary">
                    {ob.published_at ? `页面显示发布：${ob.published_at}` : '页面未显示发布时间'} ·
                    查看于 {formatClock(ob.observed_at)}
                  </div>
                  <div className="chips">
                    {ob.platform_counter && (
                      <Chip tone="amber">
                        {COUNTER_LABEL[ob.platform_counter.kind]}：{ob.platform_counter.display}
                      </Chip>
                    )}
                    {ob.price && (
                      <Chip tone="gray">
                        {PRICE_LABEL[ob.price.kind]}：{ob.price.display}
                      </Chip>
                    )}
                    {ob.buyer_voice && (
                      <Chip tone="gray">
                        买家原话{ob.buyer_voice.kind === 'reason' ? '（理由）' : ''}：“
                        {ob.buyer_voice.quote}”
                      </Chip>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {preview.unanswered.length > 0 && (
            <div>
              <h4>没有带回观察的问题</h4>
              <ul className="relay-unanswered">
                {preview.unanswered.map((u) => (
                  <li key={u.question_id}>
                    <span className="mono">{u.question_id}</span>{' '}
                    <Chip tone={u.status === 'blocked' ? 'red' : 'gray'}>
                      {u.status === 'blocked' ? '被挡住' : '没找到'}
                    </Chip>{' '}
                    {u.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="relay-actions">
            <button
              className="btn btn-primary"
              disabled={busy || selected.size === 0}
              onClick={confirm}
            >
              {busy ? '正在导入…' : `导入 ${selected.size} 条并从圆桌开始新运行`}
            </button>
            <span className="hint">原运行和它的历史保持不变。</span>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
