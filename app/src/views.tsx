/**
 * @file Presentational components for the KYC Origination Inspector.
 * Shared KYC Origination Inspector views (list, detail, decision).
 * Pure rendering — no SDK / host dependencies.
 */
import s from "./styles.module.css";
import type {
  OriginationSummary,
  OriginationWorkflow,
  WorkflowStep,
  AmlComponent,
  StepStatus,
  ComponentStatus,
  KycStatus,
  DecisionTrace,
  RuleTraceEntry,
} from "../../src/shared/types.ts";

export type ListPayload = { view: "list"; filters: Record<string, string | undefined>; results: OriginationSummary[] };
export type DetailPayload = { view: "detail"; workflow: OriginationWorkflow };
export type DecisionPayload = { view: "decision"; trace: DecisionTrace };
export type Payload = ListPayload | DetailPayload | DecisionPayload;

const KYC_TONE: Record<KycStatus, string> = {
  APPROVED: s.ok,
  REJECTED: s.bad,
  MANUAL_REVIEW: s.warn,
  DECISION_PENDING: s.warn,
  IN_PROGRESS: s.idle,
};

export function StatusPill({ status }: { status: KycStatus }) {
  const tone = KYC_TONE[status];
  const dot = tone === s.ok ? s.okDot : tone === s.bad ? s.badDot : tone === s.warn ? s.warnDot : s.idleDot;
  return (
    <span className={`${s.pill} ${tone}`}>
      <span className={`${s.dot} ${dot}`} />
      {status.replace(/_/g, " ")}
    </span>
  );
}

const STEP_TONE: Record<StepStatus, "ok" | "warn" | "bad" | "idle"> = {
  VERIFIED: "ok",
  CAPTURED: "ok",
  FAILED: "bad",
  PENDING: "idle",
  SKIPPED: "idle",
};
const COMP_TONE: Record<ComponentStatus, "ok" | "warn" | "bad" | "idle"> = {
  CLEAR: "ok",
  HIT: "bad",
  ERROR: "bad",
  REVIEW: "warn",
  PENDING: "idle",
};
const TONE_CLASS = { ok: s.ok, warn: s.warn, bad: s.bad, idle: s.idle } as const;
const NODE_CLASS = { ok: s.nodeOk, warn: s.nodeWarn, bad: s.nodeBad, idle: "" } as const;

function fmt(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ListView({ data, onOpen }: { data: ListPayload; onOpen: (id: string) => void }) {
  const active = Object.entries(data.filters).filter(([, v]) => v);
  return (
    <>
      <div className={s.filters}>
        <span className={s.muted}>{data.results.length} origination(s)</span>
        {active.map(([k, v]) => (
          <span key={k} className={s.badge}>{k}: {v}</span>
        ))}
      </div>
      <div className={s.rows}>
        {data.results.map((r) => (
          <button key={r.workflowId} className={s.row} onClick={() => onOpen(r.workflowId)}>
            <span className={s.wfid}>{r.workflowId}</span>
            <span className={s.badge}>{r.tenant === "GOTYME_PH" ? "🇵🇭 PH" : "🇿🇦 SA"}</span>
            <span className={s.badge}>{r.channel}</span>
            <span className={s.rowName}>{r.maskedName}</span>
            <StatusPill status={r.kycStatus} />
          </button>
        ))}
      </div>
    </>
  );
}

export function DetailView({
  workflow: w,
  onBack,
  onExplain,
}: {
  workflow: OriginationWorkflow;
  onBack?: () => void;
  onExplain?: () => void;
}) {
  const done = w.steps.filter((x) => x.status === "CAPTURED" || x.status === "VERIFIED").length;
  return (
    <>
      {onBack && <button className={s.backBtn} onClick={onBack}>← Back to list</button>}

      <div className={s.card}>
        <div className={s.metaGrid}>
          <Meta label="Workflow" value={w.workflowId} mono />
          <Meta label="Customer" value={w.customer.maskedName} />
          <Meta label="Tenant" value={w.tenant === "GOTYME_PH" ? "GoTyme PH" : "GoTyme SA"} />
          <Meta label="Channel" value={w.channel} />
          <Meta label="Email" value={w.customer.maskedEmail} />
          <Meta label="Phone" value={w.customer.maskedPhone} />
          <Meta label="Progress" value={`${done}/${w.steps.length} steps`} />
          <Meta label="Updated" value={fmt(w.updatedAt)} />
        </div>
      </div>

      {w.decision && <DecisionBanner d={w.decision} />}
      {onExplain && (
        <button className={s.explainBtn} onClick={onExplain}>Explain this decision →</button>
      )}

      <div className={s.sectionTitle}>Journey</div>
      <div className={s.card}>
        <div className={s.steps}>
          {w.steps.map((step, i) => (
            <StepRow key={step.key} step={step} last={i === w.steps.length - 1} />
          ))}
        </div>
      </div>

      <div className={s.sectionTitle}>AML / due diligence</div>
      <div className={s.compGrid}>
        {w.components.map((c) => <CompCard key={c.key} c={c} />)}
      </div>
    </>
  );
}

export function DecisionView({ trace, onBack }: { trace: DecisionTrace; onBack?: () => void }) {
  const tone = trace.action === "APPROVE" ? "ok" : trace.action === "DECLINE" ? "bad" : trace.action === "REFER" ? "warn" : "idle";
  return (
    <>
      {onBack && <button className={s.backBtn} onClick={onBack}>← Back</button>}

      <div className={s.decision} style={{ borderColor: `var(--${tone === "idle" ? "color-border" : tone})` }}>
        <div className={s.decisionHead}>
          <span className={`${s.pill} ${TONE_CLASS[tone]}`}>{trace.action}</span>
          <span className={s.decisionCode}>{trace.code}</span>
          <span className={s.muted} style={{ fontSize: "0.72rem" }}>· {trace.dmnTable} · hit policy {trace.hitPolicy}</span>
          {trace.projected && <span className={`${s.badge} ${s.warn}`}>PROJECTED — in progress</span>}
        </div>
        <div className={s.decisionRationale}>Matched <strong>{trace.matchedRuleId}</strong>.</div>
      </div>

      <div className={s.sectionTitle}>Inputs evaluated</div>
      <div className={s.card}>
        <div className={s.metaGrid}>
          {trace.inputs.map((i) => <Meta key={i.key} label={i.label} value={i.value} />)}
        </div>
      </div>

      <div className={s.sectionTitle}>Rule path</div>
      <div className={s.card}>
        <div className={s.ruleList}>
          {trace.rules.map((r) => <RuleRow key={r.id} r={r} />)}
        </div>
      </div>
    </>
  );
}

function RuleRow({ r }: { r: RuleTraceEntry }) {
  const tone = r.outcome === "MATCHED" ? "ok" : r.outcome === "NOT_MATCHED" ? "idle" : "idle";
  const dim = r.outcome === "NOT_EVALUATED";
  return (
    <div className={s.rule} style={dim ? { opacity: 0.45 } : undefined}>
      <span className={s.ruleId}>{r.id}</span>
      <div className={s.ruleBody}>
        <div className={s.ruleWhen}><span className={s.muted}>when</span> {r.when}</div>
        <div className={s.ruleThen}><span className={s.muted}>then</span> {r.then}</div>
      </div>
      <span className={`${s.badge} ${TONE_CLASS[tone]}`}>
        {r.outcome === "MATCHED" ? "✓ MATCHED" : r.outcome === "NOT_MATCHED" ? "—" : "skipped"}
      </span>
    </div>
  );
}

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className={s.metaItem}>
      <span className={s.metaLabel}>{label}</span>
      <span className={s.metaValue} style={mono ? { fontFamily: "var(--font-mono)", fontSize: "0.8rem" } : undefined}>{value}</span>
    </div>
  );
}

function DecisionBanner({ d }: { d: NonNullable<OriginationWorkflow["decision"]> }) {
  const tone = d.action === "APPROVE" ? "ok" : d.action === "DECLINE" ? "bad" : d.action === "REFER" ? "warn" : "idle";
  return (
    <div className={s.decision} style={{ borderColor: `var(--${tone === "idle" ? "color-border" : tone})` }}>
      <div className={s.decisionHead}>
        <span className={`${s.pill} ${TONE_CLASS[tone]}`}>{d.action}</span>
        <span className={s.decisionCode}>{d.code}</span>
        <span className={s.muted} style={{ fontSize: "0.72rem" }}>· {d.dmnTable} · {fmt(d.evaluatedAt)}</span>
      </div>
      <div className={s.decisionRationale}>{d.rationale}</div>
    </div>
  );
}

function StepRow({ step, last }: { step: WorkflowStep; last: boolean }) {
  const tone = STEP_TONE[step.status];
  return (
    <div className={s.step}>
      <div className={s.rail}>
        <div className={`${s.node} ${NODE_CLASS[tone]}`} />
        {!last && <div className={s.line} />}
      </div>
      <div className={s.stepBody}>
        <div className={s.stepLabel}>{step.label}</div>
        <div className={s.stepMeta}>
          <span>{step.transport}</span>
          <span>·</span>
          <span>{fmt(step.updatedAt)}</span>
          {step.note && <span>· {step.note}</span>}
        </div>
      </div>
      <span className={`${s.badge} ${TONE_CLASS[tone]}`}>{step.status}</span>
    </div>
  );
}

function CompCard({ c }: { c: AmlComponent }) {
  const tone = COMP_TONE[c.status];
  return (
    <div className={s.comp}>
      <div className={s.compHead}>
        <span className={s.compLabel}>{c.label}</span>
        <span className={`${s.badge} ${TONE_CLASS[tone]}`}>{c.status}</span>
      </div>
      <span className={s.compDetail}>{c.detail}</span>
    </div>
  );
}
