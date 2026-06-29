/**
 * @file KYC repository — reconstructs OriginationWorkflow aggregates from the REAL
 * event store (the `inbox` table of kyc_workflow_db), grouped by sessionId.
 *
 * SECURITY (threat-model DATA-01 + LOG-01): raw PII NEVER leaves this layer. Every
 * customer field (name, email, phone, DOB, id number) is masked here at the boundary
 * before a workflow object is constructed. The PII *tier* gate (auth/policy.ts
 * applyPii) then decides whether the already-masked contact block is shown at all.
 * Raw payloads are not logged. This is the single place that touches real PII.
 *
 * Source data: staging dump of kyc_workflow_db (CloudEvents envelopes in inbox.payload).
 * Connection via env (KYC_DB_*).
 */
import mysql from "mysql2/promise";
import type {
  OriginationWorkflow,
  WorkflowStep,
  AmlComponent,
  StepStatus,
  ComponentStatus,
  Decision,
  KycStatus,
  Tenant,
  Channel,
} from "../shared/types.ts";

export interface KycDbConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function loadDbConfig(env: NodeJS.ProcessEnv = process.env): KycDbConfig {
  return {
    // Default to IPv6 ::1 — on this machine that reaches the docker `mysql`
    // container (where the staging dumps were loaded). IPv4 127.0.0.1 is the
    // separate native mysqld holding the real local dev DB, which we leave alone.
    host: env.KYC_DB_HOST ?? "::1",
    port: parseInt(env.KYC_DB_PORT ?? "3306", 10),
    user: env.KYC_DB_USER ?? "root",
    password: env.KYC_DB_PASSWORD ?? "root",
    database: env.KYC_DB_DATABASE ?? "kyc_workflow_db",
  };
}

// ---- PII masking (always applied; raw values never escape this module) ------
function maskEmail(e?: string): string | null {
  if (!e || !e.includes("@")) return e ? "•••" : null;
  const [u, d] = e.split("@");
  return `${u.slice(0, 1)}•••@${d}`;
}
function maskPhone(dial?: string, num?: string): string | null {
  if (!num) return null;
  const last2 = num.replace(/\D/g, "").slice(-2);
  return `${dial ?? ""} •• ••• ••${last2}`.trim();
}
function maskName(first?: string, last?: string): string | null {
  const i = (s?: string) => (s ? `${s.slice(0, 1)}•••` : "");
  const out = `${i(first)} ${i(last)}`.trim();
  return out || null;
}

// ---- event → model mapping --------------------------------------------------
interface Evt {
  type: string;
  time: number;
  detail: Record<string, unknown>;
}

const STEP_FOR_EVENT: Record<string, string> = {
  CONSENT_CAPTURED: "capture-tnc",
  EMAIL_CAPTURED: "capture-email",
  PHONE_CAPTURED: "capture-cellphone",
  NATIONALITY_CAPTURED: "capture-personal-data",
  ADDRESS_CAPTURED: "capture-address",
  TAX_RESIDENCY_CAPTURED: "capture-fatca",
  USERNAME_CAPTURED: "capture-username",
  PASSCODE_CAPTURED: "capture-passcode",
  DOCUMENT_SCANNED: "idv",
  LIVENESS_ORIGINATION_CHECKED: "idv",
};

const STEP_ORDER: Array<[string, string]> = [
  ["capture-tnc", "T&C consent"],
  ["capture-email", "Email"],
  ["capture-cellphone", "Cellphone"],
  ["verify-cellphone", "OTP verification"],
  ["capture-personal-data", "Personal data / nationality"],
  ["capture-address", "Address"],
  ["capture-fatca", "FATCA / tax residency"],
  ["idv", "Identity & biometric (IDV)"],
  ["capture-username", "Username"],
  ["capture-passcode", "Passcode"],
];

function mapStepStatus(raw?: string): StepStatus {
  switch ((raw ?? "").toUpperCase()) {
    case "VERIFIED":
    case "PASSED":
    case "SUCCESS":
      return "VERIFIED";
    case "CAPTURED":
    case "CAPTURED_LOCAL_CITIZEN":
    case "CAPTURED_FOREIGNER":
      return "CAPTURED";
    case "FAILED":
    case "COMPONENT_EXPIRED":
    case "COMPONENT_EXITED":
      return "FAILED";
    default:
      return raw ? "CAPTURED" : "PENDING";
  }
}

function str(d: Record<string, unknown>, k: string): string | undefined {
  const v = d[k];
  return typeof v === "string" ? v : undefined;
}

function reconstruct(sessionId: string, evts: Evt[]): OriginationWorkflow {
  evts.sort((a, b) => a.time - b.time);
  const byStep = new Map<string, Evt>();
  let email: string | null = null;
  let phone: string | null = null;
  let name: string | null = null;
  let country = "—";
  let channelRaw = "SmartApp";

  const screening: string[] = [];
  let profiling: ComponentStatus = "PENDING";
  let cdd: ComponentStatus = "PENDING";
  let unicase: ComponentStatus = "PENDING";
  const aggregations: Array<{ type: string; status: string }> = [];
  let terminalProfile = false;

  for (const e of evts) {
    const d = e.detail;
    if (typeof d.channel === "string") channelRaw = d.channel;
    const step = STEP_FOR_EVENT[e.type];
    if (step && (!byStep.has(step) || e.type !== "LIVENESS_ORIGINATION_CHECKED")) byStep.set(step, e);

    switch (e.type) {
      case "EMAIL_CAPTURED":
        email = maskEmail(str(d, "email"));
        break;
      case "PHONE_CAPTURED":
        phone = maskPhone(str(d, "dialCode"), str(d, "phoneNumber"));
        break;
      case "DOCUMENT_SCANNED": {
        const ocr = (d.documentOCRData ?? {}) as Record<string, unknown>;
        name = maskName(str(ocr, "firstName"), str(ocr, "lastName")) ?? name;
        country = str(ocr, "issuedCountryCode") ?? country;
        break;
      }
      case "SCREENING_EVENT_RESULT": {
        const results = (d.results ?? []) as Array<Record<string, unknown>>;
        for (const r of results) {
          const res = (str(r, "screeningResult") ?? "").toUpperCase();
          if (res) screening.push(res);
        }
        break;
      }
      case "PROFILING_EVENT_RESULT": {
        const results = (d.result ?? []) as Array<Record<string, unknown>>;
        const r = (str(results[0] ?? {}, "profilingResult") ?? "").toUpperCase();
        profiling = r === "PASS" || r === "LOW" ? "CLEAR" : r ? "REVIEW" : profiling;
        break;
      }
      case "CDD_CAPTURED":
        cdd = mapComp(str(d, "status"));
        break;
      case "ATHENA_KYC_REVIEW_CASE":
      case "ATHENA_CASE":
        unicase = "REVIEW";
        break;
      case "INTERNAL_DECISION_PROCESSING": {
        const aggs = (d.decisionAggregations ?? []) as Array<Record<string, unknown>>;
        for (const a of aggs) {
          const t = str(a, "type");
          const s = str(a, "status");
          if (t && s) aggregations.push({ type: t, status: s });
        }
        break;
      }
      case "PROFILE_CREATED":
      case "ACCOUNT_CREATED":
        terminalProfile = true;
        break;
    }
  }

  // screening component from results + aggregations
  const screeningFromAgg = aggregations.filter((a) => a.type.startsWith("SCREENING")).map((a) => a.status.toUpperCase());
  const allScreening = [...screening, ...screeningFromAgg];
  const screeningStatus: ComponentStatus = allScreening.length === 0
    ? "PENDING"
    : allScreening.some((s) => s.includes("MATCH") && !s.includes("NO_MATCH"))
      ? "HIT"
      : "CLEAR";
  if (aggregations.some((a) => a.type === "PROFILE" && a.status === "CREATED")) terminalProfile = true;

  // cellphone verify step (separate from capture)
  const phoneEvt = byStep.get("capture-cellphone");
  const verified = phoneEvt && str(phoneEvt.detail, "phoneStatus")?.toUpperCase() === "VERIFIED";

  const steps: WorkflowStep[] = STEP_ORDER.map(([key, label]) => {
    if (key === "verify-cellphone") {
      const status: StepStatus = verified ? "VERIFIED" : phoneEvt ? "PENDING" : "PENDING";
      return { key, label, status, transport: "REST", updatedAt: phoneEvt ? new Date(phoneEvt.time).toISOString() : null };
    }
    const e = byStep.get(key);
    return {
      key,
      label,
      status: e ? mapStepStatus(str(e.detail, "status")) : "PENDING",
      transport: e ? "KAFKA" : "REST",
      updatedAt: e ? new Date(e.time).toISOString() : null,
    };
  });

  const components: AmlComponent[] = [
    { key: "screening", label: "Sanctions / PEP screening", status: screeningStatus, detail: allScreening.length ? `${allScreening.length} check(s): ${[...new Set(allScreening)].join(", ")}` : "Not yet run" },
    { key: "profiling", label: "Risk profiling", status: profiling, detail: profiling === "PENDING" ? "Not yet run" : `Result: ${profiling}` },
    { key: "cdd", label: "Customer due diligence", status: cdd, detail: cdd === "PENDING" ? "Not yet run" : `Status: ${cdd}` },
    { key: "unicase", label: "UniCase (AML case)", status: unicase, detail: unicase === "REVIEW" ? "Athena case raised" : "No case" },
  ];

  const { kycStatus, decision } = deriveDecision({ terminalProfile, screeningStatus, steps, channelRaw, aggregations });

  const times = evts.map((e) => e.time);
  return {
    workflowId: sessionId,
    tenant: deriveTenant(country),
    channel: (channelRaw.toUpperCase() === "KIOSK" ? "KIOSK" : "SMARTAPP") as Channel,
    kycStatus,
    createdAt: new Date(Math.min(...times)).toISOString(),
    updatedAt: new Date(Math.max(...times)).toISOString(),
    customer: { maskedName: name ?? "—", maskedEmail: email ?? "—", maskedPhone: phone ?? "—", country },
    steps,
    components,
    decision,
  };
}

function mapComp(raw?: string): ComponentStatus {
  switch ((raw ?? "").toUpperCase()) {
    case "PASSED":
    case "CLEAR":
    case "NO_MATCH":
      return "CLEAR";
    case "MATCH":
    case "HIT":
      return "HIT";
    case "FAILED":
    case "ERROR":
      return "ERROR";
    case "":
      return "PENDING";
    default:
      return "REVIEW";
  }
}

function deriveTenant(country: string): Tenant {
  return country?.toUpperCase().startsWith("ZA") ? "GOTYME_SA" : "GOTYME_PH";
}

function deriveDecision(args: {
  terminalProfile: boolean;
  screeningStatus: ComponentStatus;
  steps: WorkflowStep[];
  channelRaw: string;
  aggregations: Array<{ type: string; status: string }>;
}): { kycStatus: KycStatus; decision: Decision | null } {
  const { terminalProfile, screeningStatus, steps, channelRaw } = args;
  const table = `origination_${channelRaw.toUpperCase() === "KIOSK" ? "kiosk" : "smart_app"} (reconstructed from events)`;
  const anyFailed = steps.some((s) => s.status === "FAILED");
  const allDone = steps.every((s) => s.status === "CAPTURED" || s.status === "VERIFIED");

  if (terminalProfile) {
    return {
      kycStatus: "APPROVED",
      decision: { code: "CS-ORI-APPROVE-01", action: "APPROVE", dmnTable: table, evaluatedAt: null, rationale: "Profile/account created — onboarding completed." },
    };
  }
  if (screeningStatus === "HIT") {
    return {
      kycStatus: "MANUAL_REVIEW",
      decision: { code: "CS-ORI-REFER-04", action: "REFER", dmnTable: table, evaluatedAt: null, rationale: "Screening watchlist MATCH — routed to manual AML review." },
    };
  }
  if (anyFailed && !allDone) {
    return { kycStatus: "IN_PROGRESS", decision: null };
  }
  if (allDone) {
    return {
      kycStatus: "DECISION_PENDING",
      decision: { code: "CS-ORI-PENDING-00", action: "PENDING", dmnTable: table, evaluatedAt: null, rationale: "All steps complete; awaiting final aggregation/decision." },
    };
  }
  return { kycStatus: "IN_PROGRESS", decision: null };
}

// ---- DB access --------------------------------------------------------------
let cache: OriginationWorkflow[] | null = null;

export async function loadWorkflows(config: KycDbConfig = loadDbConfig(), refresh = false): Promise<OriginationWorkflow[]> {
  if (cache && !refresh) return cache;
  const conn = await mysql.createConnection(config);
  try {
    const [rows] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT type, payload FROM inbox WHERE payload IS NOT NULL",
    );
    const bySession = new Map<string, Evt[]>();
    for (const row of rows) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(row.payload as string);
      } catch {
        continue;
      }
      const detail = (obj.detail ?? {}) as Record<string, unknown>;
      const sid = typeof detail.sessionId === "string" ? detail.sessionId : null;
      if (!sid) continue;
      const time = typeof obj.time === "number" ? obj.time : Date.parse(String(obj.time)) || 0;
      const list = bySession.get(sid) ?? [];
      list.push({ type: String(row.type ?? obj.type ?? ""), time, detail });
      bySession.set(sid, list);
    }
    const all = [...bySession.entries()].map(([sid, evts]) => reconstruct(sid, evts));
    all.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    cache = all;
    return all;
  } finally {
    await conn.end();
  }
}
