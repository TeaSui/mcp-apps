/**
 * Entry point for the KYC Origination Inspector MCP server.
 * HTTP:  tsx main.ts            (Streamable HTTP on PORT, default 3001)
 * stdio: tsx main.ts --stdio
 *
 * Auth is delegated to the Spring Boot backend (SPRING_API_BASE). The
 * Authorization header from the MCP caller is forwarded on each tool call.
 * stdio is a local, single-trusted-user transport (Claude Desktop): no
 * Authorization header is forwarded — the Spring backend falls back to
 * its dev-mode scopes when AUTH_MODE=dev.
 */
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import cors from "cors";
import type { Request, Response } from "express";
import { createServer } from "./server.ts";

export async function startStreamableHTTPServer(): Promise<void> {
  const port = parseInt(process.env.PORT ?? "3001", 10);
  const app = createMcpExpressApp({ host: "0.0.0.0" });

  const origins = process.env.CORS_ORIGINS?.split(",").map((o) => o.trim()).filter(Boolean);
  app.use(cors(origins && origins.length ? { origin: origins } : {}));

  app.all("/mcp", async (req: Request, res: Response) => {
    const authHeader = req.header("authorization") ?? null;
    const server = createServer(authHeader);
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
    console.log(`KYC Origination Inspector MCP server on http://localhost:${port}/mcp`);
    console.log(`Spring backend: ${process.env.SPRING_API_BASE ?? "http://localhost:8080"}`);
  });

  const shutdown = () => {
    console.log("\nShutting down...");
    httpServer.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export async function startStdioServer(): Promise<void> {
  await createServer(null).connect(new StdioServerTransport());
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
