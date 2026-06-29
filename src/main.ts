/**
 * Entry point for the KYC Origination Inspector MCP server.
 * HTTP:  tsx main.ts            (Streamable HTTP on PORT, default 3001)
 * stdio: tsx main.ts --stdio
 *
 * HTTP path runs the EntraID auth middleware (AUTH_MODE=strict for production,
 * dev locally) and threads the resolved caller into each per-request server.
 * stdio is a local, single-trusted-user transport (Claude Desktop): it uses a
 * dev caller — do NOT expose stdio to untrusted multi-tenant use.
 */
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import cors from "cors";
import type { Request, Response } from "express";
import { createServer } from "./server.ts";
import { authorize } from "./auth/policy.ts";
import { createAuthMiddleware, devCaller, resolveAuthMode } from "./auth/middleware.ts";

export async function startStreamableHTTPServer(): Promise<void> {
  const port = parseInt(process.env.PORT ?? "3001", 10);
  const mode = resolveAuthMode();
  const authMiddleware = createAuthMiddleware(); // throws in strict mode if EntraID config absent

  const app = createMcpExpressApp({ host: "0.0.0.0" });
  // Tighten CORS for production: set CORS_ORIGINS to a comma-separated allowlist.
  // Falls back to permissive only when unset (local dev convenience).
  const origins = process.env.CORS_ORIGINS?.split(",").map((o) => o.trim()).filter(Boolean);
  app.use(cors(origins && origins.length ? { origin: origins } : {}));

  app.all("/mcp", authMiddleware, async (req: Request, res: Response) => {
    // The middleware sets req.caller (a verified EntraID identity in strict mode,
    // or the synthetic dev caller in dev mode). If it is somehow unset, DENY —
    // never fall back to a privileged identity inside the request path.
    if (!req.caller) {
      res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Authentication failed" } });
      return;
    }
    const authz = authorize(req.caller);
    const server = createServer(authz);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP error:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  const httpServer = app.listen(port, (err?: Error) => {
    if (err) {
      console.error("Failed to start server:", err);
      process.exit(1);
    }
    console.log(`KYC Origination Inspector MCP server on http://localhost:${port}/mcp (auth: ${mode})`);
  });

  const shutdown = () => {
    console.log("\nShutting down...");
    httpServer.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export async function startStdioServer(): Promise<void> {
  // Local, single-trusted-user transport. Uses a dev caller.
  await createServer(authorize(devCaller())).connect(new StdioServerTransport());
}

async function main() {
  if (process.argv.includes("--stdio")) {
    await startStdioServer();
  } else {
    await startStreamableHTTPServer();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
