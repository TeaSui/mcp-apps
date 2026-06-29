/**
 * @file KYC Origination Inspector — live MCP App entry.
 * Wires the MCP Apps SDK to the shared views: receives tool results
 * (search_originations → list, get_origination_workflow → detail) and lets
 * the user drill into a workflow by calling the detail tool on the server.
 */
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import s from "./styles.module.css";
import { ListView, DetailView, DecisionView, StatusPill, type ListPayload, type Payload } from "./views.tsx";

type WithSource = Payload & { source?: "db" };

function readPayload(r: CallToolResult | null): WithSource | null {
  const sc = (r as { structuredContent?: unknown } | null)?.structuredContent as WithSource | undefined;
  return sc && (sc.view === "list" || sc.view === "detail" || sc.view === "decision") ? sc : null;
}

function InspectorApp() {
  const [payload, setPayload] = useState<WithSource | null>(null);
  const [lastList, setLastList] = useState<ListPayload | null>(null);
  const [, setHostContext] = useState<McpUiHostContext | undefined>();
  const dataLabel = payload ? "live KYC data · PII masked" : "Identity & Customer";

  const { app, error } = useApp({
    appInfo: { name: "KYC Origination Inspector", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (app) => {
      app.onteardown = async () => ({});
      app.ontoolresult = async (result) => {
        const p = readPayload(result as CallToolResult);
        if (p) {
          setPayload(p);
          if (p.view === "list") setLastList(p);
        }
      };
      app.onerror = console.error;
      app.onhostcontextchanged = (params) => setHostContext((prev) => ({ ...prev, ...params }));
    },
  });

  useEffect(() => {
    if (app) setHostContext(app.getHostContext());
  }, [app]);

  const callTool = useCallback(
    async (name: string, workflowId: string) => {
      if (!app) return;
      try {
        const result = await app.callServerTool({ name, arguments: { workflowId } });
        const p = readPayload(result as CallToolResult);
        if (p) setPayload(p);
      } catch (e) {
        console.error(e);
      }
    },
    [app],
  );
  const openWorkflow = useCallback((id: string) => callTool("get_origination_workflow", id), [callTool]);
  const explainDecision = useCallback((id: string) => callTool("explain_decision", id), [callTool]);

  if (error) return <main className={s.main}><strong>Error:</strong> {error.message}</main>;
  if (!app) return <main className={s.main}><span className={s.muted}>Connecting…</span></main>;

  return (
    <main className={s.main}>
      <div className={s.header}>
        <div>
          <h1 className={s.title}>KYC Origination Inspector</h1>
          <p className={s.subtitle}>POD InC · {dataLabel}</p>
        </div>
        {payload?.view === "detail" && <StatusPill status={payload.workflow.kycStatus} />}
      </div>

      {!payload && (
        <div className={s.placeholder}>
          Run <code>search_originations</code> or <code>get_origination_workflow</code> to begin.
        </div>
      )}

      {payload?.view === "list" && <ListView data={payload} onOpen={openWorkflow} />}

      {payload?.view === "detail" && (
        <DetailView
          workflow={payload.workflow}
          onBack={lastList ? () => setPayload(lastList) : undefined}
          onExplain={() => explainDecision(payload.workflow.workflowId)}
        />
      )}

      {payload?.view === "decision" && (
        <DecisionView trace={payload.trace} onBack={() => openWorkflow(payload.trace.workflowId)} />
      )}

      <div className={s.footer}>
        Reconstructed from the KYC event store (inbox). PII masked at the data layer.{" "}
        Production use requires an EntraID-authenticated connector with per-caller authorization
        (see server security note).
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <InspectorApp />
  </StrictMode>,
);
