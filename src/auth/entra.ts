/**
 * @file Reusable EntraID (Azure AD) token verifier for POD InC MCP Apps.
 *
 * Verifies a Bearer access token issued by Microsoft EntraID against the
 * tenant's JWKS, checks issuer + audience, and extracts a normalized caller
 * identity (scopes + app roles). This is the single place every POD InC MCP
 * App should validate identity — point your server's middleware at `verifyEntraToken`.
 *
 * Config comes from env (no secrets in code):
 *   ENTRA_TENANT_ID   - the directory (tenant) GUID
 *   ENTRA_AUDIENCE    - the API's Application ID URI or client id (aud claim)
 *
 * Verification is performed with `jose` against the tenant JWKS endpoint; keys
 * are cached and rotated automatically by `createRemoteJWKSet`.
 */
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

export interface EntraConfig {
  tenantId: string;
  audience: string;
}

export interface CallerIdentity {
  /** oid (stable object id) when present, else sub */
  subject: string;
  name?: string;
  /** delegated permissions from the `scp` claim, space-delimited in the token */
  scopes: string[];
  /** application roles from the `roles` claim */
  roles: string[];
  tenantId?: string;
  raw: JWTPayload;
}

export class AuthError extends Error {
  constructor(message: string, readonly status = 401) {
    super(message);
    this.name = "AuthError";
  }
}

export function loadEntraConfig(env: NodeJS.ProcessEnv = process.env): EntraConfig | null {
  const tenantId = env.ENTRA_TENANT_ID;
  const audience = env.ENTRA_AUDIENCE;
  if (!tenantId || !audience) return null;
  return { tenantId, audience };
}

function issuerFor(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}/v2.0`;
}
function jwksUriFor(tenantId: string): string {
  return `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
}

// Cache one JWKS resolver per tenant for the process lifetime.
const jwksCache = new Map<string, JWTVerifyGetKey>();
function jwksFor(tenantId: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(tenantId);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUriFor(tenantId)));
    jwksCache.set(tenantId, jwks);
  }
  return jwks;
}

function splitScopes(payload: JWTPayload): string[] {
  const scp = payload["scp"];
  if (typeof scp === "string") return scp.split(" ").filter(Boolean);
  if (Array.isArray(scp)) return scp.filter((x): x is string => typeof x === "string");
  return [];
}
function appRoles(payload: JWTPayload): string[] {
  const roles = payload["roles"];
  return Array.isArray(roles) ? roles.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Verify an EntraID access token and return the normalized caller identity.
 * Throws AuthError(401) on any verification failure.
 */
export async function verifyEntraToken(token: string, config: EntraConfig): Promise<CallerIdentity> {
  if (!token) throw new AuthError("Authentication failed");
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, jwksFor(config.tenantId), {
      issuer: issuerFor(config.tenantId),
      audience: config.audience,
      algorithms: ["RS256"], // EntraID signs with RS256; pin to avoid algorithm substitution
      clockTolerance: "5s",
    }));
  } catch (e) {
    // Log the detailed reason server-side only; never reflect jose internals to the client.
    console.error("[auth] token verification failed:", (e as Error).message);
    throw new AuthError("Authentication failed");
  }

  // EntraID v2.0 hardening: reject v1 tokens and cross-tenant tokens explicitly.
  if (payload["ver"] !== "2.0") {
    console.error(`[auth] rejected non-v2 token (ver=${String(payload["ver"])})`);
    throw new AuthError("Authentication failed");
  }
  if (payload["tid"] !== config.tenantId) {
    console.error(`[auth] rejected token from unexpected tenant (tid=${String(payload["tid"])})`);
    throw new AuthError("Authentication failed");
  }

  const subject = (payload["oid"] as string | undefined) ?? payload.sub;
  if (!subject) throw new AuthError("Authentication failed");

  return {
    subject,
    name: payload["name"] as string | undefined,
    scopes: splitScopes(payload),
    roles: appRoles(payload),
    tenantId: payload["tid"] as string | undefined,
    raw: payload,
  };
}

/** Extract the bearer token from an Authorization header value. */
export function bearerFromHeader(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1] : null;
}
