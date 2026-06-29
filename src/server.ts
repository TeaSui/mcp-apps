/**
 * @file MCP server for the KYC Origination Inspector app (POD InC — Identity & Customer).
 *
 * Tools (all share one UI resource):
 *   - search_originations:     filtered list of origination workflows (master view)
 *   - get_origination_workflow: full state of one workflow (detail view)
 *   - explain_decision:        walk the DMN rule path that produced the decision
 *
 * AUTHZ: createServer takes an Authz (resolved by auth/middleware from an EntraID
 * token, or a dev caller locally). Every tool checks `kyc.read`; customer PII is
 * redacted for callers without `kyc.pii.read`. See auth/ and docs/security/entra-auth.md.
 *
 */
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { summarize, evaluateDecision } from "./domain.ts";
import type { OriginationSummary, OriginationWorkflow } from "./shared/types.ts";
import { authorize, applyPii, type Authz } from "./auth/policy.ts";
import { devCaller } from "./auth/middleware.ts";
import { loadWorkflows } from "./repo/kycRepository.ts";

async function getWorkflows(): Promise<{ data: OriginationWorkflow[]; source: "db" }> {
  return { data: await loadWorkflows(), source: "db" };
}

const DIST_DIR = path.join(import.meta.dirname, "..", "dist");

const RESOURCE_URI = "ui://kyc-origination-inspector/mcp-app.html";

function denied(): CallToolResult {
  return {
    content: [{ type: "text", text: "Access denied: caller lacks the `kyc.read` scope." }],
    isError: true,
  };
}

export function createServer(authz: Authz = authorize(devCaller())): McpServer {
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
      if (!authz.canRead) return denied();
      const { data, source } = await getWorkflows();
      const results: OriginationSummary[] = data.filter(
        (w) =>
          (!tenant || w.tenant === tenant) &&
          (!channel || w.channel === channel) &&
          (!status || w.kycStatus === status),
      ).map(summarize);

      const summaryText =
        results.length === 0
          ? "No originations match those filters."
          : `${results.length} origination(s):\n` +
            results
              .map((r) => `- ${r.workflowId} [${r.tenant}/${r.channel}] ${r.kycStatus} — ${r.maskedName} (${r.decisionCode ?? "no decision"})`)
              .join("\n");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "list", filters: { tenant, channel, status }, results, source },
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
      if (!authz.canRead) return denied();
      const { data, source } = await getWorkflows();
      const found = data.find((w) => w.workflowId === workflowId);
      if (!found) {
        return {
          content: [{ type: "text", text: `No origination found with id "${workflowId}". Try search_originations.` }],
          isError: true,
        };
      }
      const wf = applyPii(found, authz.piiTier);
      const done = wf.steps.filter((s) => s.status === "CAPTURED" || s.status === "VERIFIED").length;
      const summaryText =
        `Origination ${wf.workflowId} [${wf.tenant}/${wf.channel}] — status ${wf.kycStatus}. ` +
        `${done}/${wf.steps.length} steps complete. ` +
        (wf.decision ? `Decision: ${wf.decision.action} (${wf.decision.code}) — ${wf.decision.rationale}` : "No decision yet.");

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "detail", workflow: wf, source },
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
      if (!authz.canRead) return denied();
      const { data, source } = await getWorkflows();
      const wf = data.find((w) => w.workflowId === workflowId);
      if (!wf) {
        return {
          content: [{ type: "text", text: `No origination found with id "${workflowId}". Try search_originations.` }],
          isError: true,
        };
      }
      const trace = evaluateDecision(wf);
      const matched = trace.rules.find((r) => r.outcome === "MATCHED");
      const inputsText = trace.inputs.map((i) => `  ${i.label}: ${i.value}`).join("\n");
      const summaryText =
        `Decision for ${trace.workflowId} (${trace.dmnTable}, hit policy FIRST)${trace.projected ? " [projected — in progress]" : ""}:\n` +
        `Inputs:\n${inputsText}\n` +
        `Matched ${trace.matchedRuleId}: ${matched?.when} → ${trace.action} (${trace.code}).`;

      return {
        content: [{ type: "text", text: summaryText }],
        structuredContent: { view: "decision", trace, source },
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
