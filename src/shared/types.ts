/**
 * @file Shared domain types for the KYC Origination Inspector.
 *
 * Imported by BOTH the server (src/) and the browser App (app/). Types only —
 * no runtime code, no server-only or browser-only dependencies — so it can be
 * imported across the client/server boundary without leaking either side's deps.
 */

export type Tenant = "GOTYME_PH" | "GOTYME_SA";
export type Channel = "SMARTAPP" | "KIOSK";
export type KycStatus =
  | "IN_PROGRESS"
  | "DECISION_PENDING"
  | "APPROVED"
  | "REJECTED"
  | "MANUAL_REVIEW";

export type StepStatus = "PENDING" | "CAPTURED" | "VERIFIED" | "FAILED" | "SKIPPED";
export type Transport = "REST" | "KAFKA" | "SQS";

export interface WorkflowStep {
  key: string;
  label: string;
  status: StepStatus;
  transport: Transport;
  updatedAt: string | null;
  note?: string;
}

export type ComponentStatus = "PENDING" | "CLEAR" | "HIT" | "REVIEW" | "ERROR";

export interface AmlComponent {
  key: string;
  label: string;
  status: ComponentStatus;
  detail: string;
}

export interface Decision {
  code: string;
  action: "APPROVE" | "DECLINE" | "REFER" | "PENDING";
  dmnTable: string;
  evaluatedAt: string | null;
  rationale: string;
}

export interface OriginationWorkflow {
  workflowId: string;
  tenant: Tenant;
  channel: Channel;
  kycStatus: KycStatus;
  createdAt: string;
  updatedAt: string;
  customer: {
    maskedName: string;
    maskedEmail: string;
    maskedPhone: string;
    country: string;
  };
  steps: WorkflowStep[];
  components: AmlComponent[];
  decision: Decision | null;
}

export interface OriginationSummary {
  workflowId: string;
  tenant: Tenant;
  channel: Channel;
  kycStatus: KycStatus;
  maskedName: string;
  updatedAt: string;
  decisionCode: string | null;
}

// --- DMN decision trace ----------------------------------------------------
export interface DecisionInput {
  key: string;
  label: string;
  value: string;
}
export interface RuleTraceEntry {
  id: string;
  when: string;
  then: string;
  outcome: "MATCHED" | "NOT_MATCHED" | "NOT_EVALUATED";
}
export interface DecisionTrace {
  workflowId: string;
  dmnTable: string;
  hitPolicy: "FIRST";
  inputs: DecisionInput[];
  rules: RuleTraceEntry[];
  matchedRuleId: string;
  action: Decision["action"];
  code: string;
  projected: boolean; // true when the workflow has no persisted decision yet
}
