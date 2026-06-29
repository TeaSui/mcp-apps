/**
 * @file Server-only KYC domain logic: the DMN decision evaluator and workflow summarizer.
 * Real data comes from repo/kycRepository.ts.
 * Shared types live in src/shared/types.ts (imported below).
 */
import type {
  Decision,
  OriginationWorkflow,
  OriginationSummary,
  DecisionInput,
  RuleTraceEntry,
  DecisionTrace,
} from "./shared/types.ts";


// --- DMN decision trace ----------------------------------------------------
// Models a Camunda DMN table with hit policy FIRST: rules are evaluated top to
// bottom, the first matching rule wins, later rules are not evaluated. The real
// service evaluates origination_kiosk/origination_smart_app tables; this mirrors
// that shape so "explain this decision" can walk the rule path.

interface RuleDef {
  id: string;
  when: string;
  then: string;
  action: Decision["action"];
  code: string;
  test: (i: Record<string, string>) => boolean;
}

const DECISION_RULES: RuleDef[] = [
  {
    id: "R1",
    when: "idv = FAILED OR cdd = ERROR",
    then: "DECLINE — identity could not be verified",
    action: "DECLINE",
    code: "CS-ORI-DECLINE-09",
    test: (i) => i.idv === "FAILED" || i.cdd === "ERROR",
  },
  {
    id: "R2",
    when: "screening = HIT OR profiling = REVIEW",
    then: "REFER — route to manual AML review (UniCase)",
    action: "REFER",
    code: "CS-ORI-REFER-04",
    test: (i) => i.screening === "HIT" || i.profiling === "REVIEW",
  },
  {
    id: "R3",
    when: "stepsComplete = false OR any component = PENDING",
    then: "PENDING — awaiting steps / aggregation",
    action: "PENDING",
    code: "CS-ORI-PENDING-00",
    test: (i) =>
      i.stepsComplete !== "true" ||
      [i.screening, i.profiling, i.cdd, i.unicase].includes("PENDING") ||
      i.idv !== "VERIFIED",
  },
  {
    id: "R4",
    when: "screening = CLEAR AND profiling = CLEAR AND cdd = CLEAR AND idv = VERIFIED AND stepsComplete = true",
    then: "APPROVE — low-risk, fully verified",
    action: "APPROVE",
    code: "CS-ORI-APPROVE-01",
    test: (i) =>
      i.screening === "CLEAR" &&
      i.profiling === "CLEAR" &&
      i.cdd === "CLEAR" &&
      i.idv === "VERIFIED" &&
      i.stepsComplete === "true",
  },
  {
    id: "R5",
    when: "otherwise (default)",
    then: "REFER — manual review (no rule matched)",
    action: "REFER",
    code: "CS-ORI-REFER-04",
    test: () => true,
  },
];

function compStatus(w: OriginationWorkflow, key: string): string {
  return w.components.find((c) => c.key === key)?.status ?? "PENDING";
}

export function evaluateDecision(w: OriginationWorkflow): DecisionTrace {
  const idvStep = w.steps.find((s) => s.key === "idv");
  const stepsComplete = w.steps.every((s) => s.status === "CAPTURED" || s.status === "VERIFIED");

  const env: Record<string, string> = {
    idv: idvStep?.status ?? "PENDING",
    screening: compStatus(w, "screening"),
    profiling: compStatus(w, "profiling"),
    cdd: compStatus(w, "cdd"),
    unicase: compStatus(w, "unicase"),
    stepsComplete: String(stepsComplete),
  };

  const inputs: DecisionInput[] = [
    { key: "idv", label: "Identity & biometric (IDV)", value: env.idv },
    { key: "screening", label: "Sanctions / PEP screening", value: env.screening },
    { key: "profiling", label: "Risk profiling", value: env.profiling },
    { key: "cdd", label: "Customer due diligence", value: env.cdd },
    { key: "unicase", label: "UniCase (AML case)", value: env.unicase },
    { key: "stepsComplete", label: "All steps complete", value: env.stepsComplete },
  ];

  const rules: RuleTraceEntry[] = [];
  let matched: RuleDef | null = null;
  for (const r of DECISION_RULES) {
    if (matched) {
      rules.push({ id: r.id, when: r.when, then: r.then, outcome: "NOT_EVALUATED" });
      continue;
    }
    if (r.test(env)) {
      matched = r;
      rules.push({ id: r.id, when: r.when, then: r.then, outcome: "MATCHED" });
    } else {
      rules.push({ id: r.id, when: r.when, then: r.then, outcome: "NOT_MATCHED" });
    }
  }
  const win = matched ?? DECISION_RULES[DECISION_RULES.length - 1];

  return {
    workflowId: w.workflowId,
    dmnTable: w.decision?.dmnTable ?? `origination_${w.channel === "KIOSK" ? "kiosk" : "smart_app"}`,
    hitPolicy: "FIRST",
    inputs,
    rules,
    matchedRuleId: win.id,
    action: win.action,
    code: win.code,
    projected: w.decision === null,
  };
}

export function summarize(w: OriginationWorkflow): OriginationSummary {
  return {
    workflowId: w.workflowId,
    tenant: w.tenant,
    channel: w.channel,
    kycStatus: w.kycStatus,
    maskedName: w.customer.maskedName,
    updatedAt: w.updatedAt,
    decisionCode: w.decision?.code ?? null,
  };
}
