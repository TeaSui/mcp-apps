package com.tyme.kycinspector.service;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Service;

import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Extracts scopes from the current request context.
 *
 * Dev mode: parses DEV_SCOPES env var (space-separated).
 * Strict mode: reads JWT scp (space-separated string) and roles claims.
 */
@Service
public class ScopeExtractor {

    private final String authMode;
    private final String devScopes;

    public ScopeExtractor(
            @Value("${app.auth-mode:dev}") String authMode,
            @Value("${app.dev-scopes:kyc.read kyc.pii.read}") String devScopes) {
        this.authMode = authMode;
        this.devScopes = devScopes;
    }

    public Set<String> extract(HttpServletRequest request) {
        if ("dev".equalsIgnoreCase(authMode)) {
            return parseSpaceSeparated(devScopes);
        }
        // Strict mode: extract from JWT principal
        return extractFromSecurityContext();
    }

    private Set<String> extractFromSecurityContext() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(auth.getPrincipal() instanceof Jwt jwt)) {
            return Collections.emptySet();
        }

        Set<String> scopes = new HashSet<>();

        // scp claim: space-separated string (e.g., "kyc.read kyc.pii.read")
        Object scp = jwt.getClaim("scp");
        if (scp instanceof String s) {
            scopes.addAll(parseSpaceSeparated(s));
        } else if (scp instanceof Collection<?> coll) {
            coll.forEach(v -> scopes.add(String.valueOf(v)));
        }

        // roles claim: JSON array
        Object roles = jwt.getClaim("roles");
        if (roles instanceof Collection<?> coll) {
            coll.forEach(v -> scopes.add(String.valueOf(v)));
        }

        return scopes;
    }

    private Set<String> parseSpaceSeparated(String value) {
        if (value == null || value.isBlank()) {
            return Collections.emptySet();
        }
        return new HashSet<>(Arrays.asList(value.trim().split("\\s+")));
    }
}
