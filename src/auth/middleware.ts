/**
 * @file Express auth middleware that resolves a CallerIdentity for each request.
 *
 * AUTH_MODE controls behavior:
 *   - "strict" (production): require a valid EntraID bearer token. EntraID config
 *     (ENTRA_TENANT_ID + ENTRA_AUDIENCE) MUST be present or the server refuses to
 *     start. Missing/invalid token → 401.
 *   - "dev" (default for local): no token required; a synthetic local caller is
 *     used. Scopes come from DEV_SCOPES (default "kyc.read kyc.pii.read").
 *     NEVER deploy with AUTH_MODE=dev.
 *
 * On success the resolved CallerIdentity is attached as `req.caller`.
 */
import type { NextFunction, Request, Response } from "express";
import { bearerFromHeader, loadEntraConfig, verifyEntraToken, AuthError, type CallerIdentity, type EntraConfig } from "./entra.ts";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      caller?: CallerIdentity;
    }
  }
}

export type AuthMode = "strict" | "dev";

export function resolveAuthMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  return env.AUTH_MODE === "strict" ? "strict" : "dev";
}

export function devCaller(env: NodeJS.ProcessEnv = process.env): CallerIdentity {
  const scopes = (env.DEV_SCOPES ?? "kyc.read kyc.pii.read").split(" ").filter(Boolean);
  return { subject: "dev-local", name: "Local Dev", scopes, roles: [], raw: {} };
}

/**
 * Build the middleware. In strict mode, throws at construction time if EntraID
 * config is absent — fail fast rather than silently allow unauthenticated access.
 */
export function createAuthMiddleware(env: NodeJS.ProcessEnv = process.env) {
  const mode = resolveAuthMode(env);
  let config: EntraConfig | null = null;

  if (mode === "strict") {
    config = loadEntraConfig(env);
    if (!config) {
      throw new Error(
        "AUTH_MODE=strict requires ENTRA_TENANT_ID and ENTRA_AUDIENCE. Refusing to start unauthenticated.",
      );
    }
  }

  return async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (mode === "dev") {
      req.caller = devCaller(env);
      next();
      return;
    }
    try {
      const token = bearerFromHeader(req.header("authorization"));
      if (!token) throw new AuthError("Missing Authorization: Bearer <token>");
      req.caller = await verifyEntraToken(token, config!);
      next();
    } catch (e) {
      const status = e instanceof AuthError ? e.status : 401;
      // Log detail server-side; return a generic message to the client.
      console.error("[auth] request rejected:", (e as Error).message);
      res.status(status).json({ error: { code: "UNAUTHENTICATED", message: "Authentication failed" } });
    }
  };
}
