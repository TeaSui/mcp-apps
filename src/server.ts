/**
 * @file MCP server for the KYC Origination Inspector app (POD InC — Identity & Customer).
 *
 * Tools (all share one UI resource):
 *   - search_originations:      filtered list of origination workflows (master view)
 *   - get_origination_workflow:  full state of one workflow (detail view)
 *   - explain_decision:          walk the DMN rule path that produced the decision
 *
 * Data comes from the Spring Boot backend (SPRING_API_BASE env). Auth is delegated:
 * the Authorization header from the MCP caller is forwarded on every API call; the
 * Spring service validates the EntraID token and enforces scope/PII policy.
 */
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import type { OriginationSummary, OriginationWorkflow, DecisionTrace } from "./shared/types.ts";

const DIST_DIR = path.join(import.meta.dirname, "..", "dist");
const RESOURCE_URI = "ui://kyc-origination-inspector/mcp-app.html";
const SPRING_API = (process.env.SPRING_API_BASE ?? "http://localhost:8080").replace(/\/$/, "");

// ---- Spring API client -------------------------------------------------------

interface ApiOk<T> { ok: true; data: T }
interface ApiErr  { ok: false; status: number; message: string }
type ApiResult<T> = ApiOk<T> | ApiErr;

async function apiGet<T>(endpoint: string, authHeader: string | null): Promise<ApiResult<T>> {
  const headers: HeadersInit = { "Accept": "application/json" };
  if (authHeader) (headers as Record<string, string>)["Authorization"] = authHeader;
  let res: Response;
  try {
    res = await fetch(`${SPRING_API}${endpoint}`, { headers });
  } catch (e) {
    return { ok: false, status: 503, message: `Backend unreachable: ${(e as Error).message}` };
  }
  const body = await res.json() as Record<string, unknown>;
  if (!res.ok) {
    const err = (body?.error ?? {}) as Record<string, unknown>;
    return { ok: false, status: res.status, message: String(err.message ?? `HTTP ${res.status}`) };
  }
  return { ok: true, data: body.data as T };
}

function forbidden(): CallToolResult {
  return { content: [{ type: "text", text: "Access denied: caller lacks the `kyc.read` scope." }], isError: true };
}

function apiError(result: ApiErr): CallToolResult {
  return { content: [{ type: "text", text: `Error (${result.status}): ${result.message}` }], isError: true };
}

// ---- Server factory ----------------------------------------------------------

export function createServer(authHeader: string | null = null): McpServer {
  const server = new McpServer({ name: "KYC Origination Inspector", version: "0.1.0" });

  // --- Tool 1: search/list originations ---------------------------------
  registerAppTool(server,
    "search_originations",
    {
      title: "Search KYC Originations",
      description:
        "List and filter KYC origination workflows. Filter by tenant, channel, or KYC status. Returns a summary list rendered as an interactive table.",
      inputSchema: {
        tenant: z.enum(["GOTYME_PH", "GOTYME_SA"]).optional().describe("Tenant filter"),
        channel: z.enum(["SMARTAPP", "KIOSK"]).optional().describe("Origination channel filter"),
        status: z
          .enum(["IN_PROGRESS", "DECISION_PENDING", "APPROVED", "REJECTED", "MANUAL_REVIEW"])
          .optional()
          .describe("KYC status filter"),
      },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ tenant, channel, status }): Promise<CallToolResult> => {
      const params = new URLSearchParams();
      if (tenant)  params.set("tenant", tenant);
      if (channel) params.set("channel", channel);
      if (status)  params.set("status", status);

      const result = await apiGet<OriginationSummary[]>(
        `/api/originations?${params.toString()}`,
        authHeader,
      );

      if (!result.ok) {
        return result.status === 403 ? forbidden() : apiError(result);
      }

      const results = result.data;
      const summaryText =
        results.length === 0
          ? "No originations match those filters."
          : `${results.length} origination(s):\n` +
            results
              .map((r) => `- ${r.workflowId} [${r.tenant}/${r.channel}] ${r.kycStatus} — ${r.maskedName} (${r.decisionCode ?? "no decision"})`)
              .join("\n");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "list", filters: { tenant, channel, status }, results, source: "db" },
      };
    },
  );

  // --- Tool 2: get one workflow -----------------------------------------
  registerAppTool(server,
    "get_origination_workflow",
    {
      title: "Get KYC Origination Workflow",
      description:
        "Retrieve the full state of one KYC origination workflow by id: step-by-step journey, AML component status (screening / profiling / CDD / UniCase), and the DMN decision. Renders the detailed workflow inspector UI.",
      inputSchema: { workflowId: z.string().describe("Origination workflow id, e.g. wf_ph_0a91c2") },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ workflowId }): Promise<CallToolResult> => {
      const result = await apiGet<OriginationWorkflow>(
        `/api/originations/${encodeURIComponent(workflowId)}`,
        authHeader,
      );

      if (!result.ok) {
        if (result.status === 403) return forbidden();
        if (result.status === 404) {
          return { content: [{ type: "text", text: `No origination found with id "${workflowId}". Try search_originations.` }], isError: true };
        }
        return apiError(result);
      }

      const wf = result.data;
      const done = wf.steps.filter((s) => s.status === "CAPTURED" || s.status === "VERIFIED").length;
      const summaryText =
        `Origination ${wf.workflowId} [${wf.tenant}/${wf.channel}] — status ${wf.kycStatus}. ` +
        `${done}/${wf.steps.length} steps complete. ` +
        (wf.decision ? `Decision: ${wf.decision.action} (${wf.decision.code}) — ${wf.decision.rationale}` : "No decision yet.");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "detail", workflow: wf, source: "db" },
      };
    },
  );

  // --- Tool 3: explain the DMN decision ---------------------------------
  registerAppTool(server,
    "explain_decision",
    {
      title: "Explain KYC Decision",
      description:
        "Explain WHY a KYC origination got its decision: walks the DMN decision table (hit policy FIRST) showing the evaluated inputs, each rule, which rule matched, and which were skipped. For in-progress workflows it shows the projected outcome.",
      inputSchema: { workflowId: z.string().describe("Origination workflow id, e.g. wf_ph_4d7e10") },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async ({ workflowId }): Promise<CallToolResult> => {
      const result = await apiGet<DecisionTrace>(
        `/api/originations/${encodeURIComponent(workflowId)}/decision`,
        authHeader,
      );

      if (!result.ok) {
        if (result.status === 403) return forbidden();
        if (result.status === 404) {
          return { content: [{ type: "text", text: `No origination found with id "${workflowId}". Try search_originations.` }], isError: true };
        }
        return apiError(result);
      }

      const trace = result.data;
      const matched = trace.rules.find((r) => r.outcome === "MATCHED");
      const inputsText = trace.inputs.map((i) => `  ${i.label}: ${i.value}`).join("\n");
      const summaryText =
        `Decision for ${trace.workflowId} (${trace.dmnTable}, hit policy FIRST)${trace.projected ? " [projected — in progress]" : ""}:\n` +
        `Inputs:\n${inputsText}\n` +
        `Matched ${trace.matchedRuleId}: ${matched?.when} → ${trace.action} (${trace.code}).`;

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "decision", trace, source: "db" },
      };
    },
  );

  // --- Resource: the bundled UI -----------------------------------------
  registerAppResource(server,
    RESOURCE_URI,
    RESOURCE_URI,
    { mimeType: RESOURCE_MIME_TYPE },
    async (): Promise<ReadResourceResult> => {
      const html = await fs.readFile(path.join(DIST_DIR, "mcp-app.html"), "utf-8");
      return { contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }] };
    },
  );

  return server;
}
