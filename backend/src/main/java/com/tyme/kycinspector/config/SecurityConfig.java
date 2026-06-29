package com.tyme.kycinspector.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.web.SecurityFilterChain;

/**
 * Security configuration.
 *
 * AUTH_MODE=dev  — permits all requests; no JWT validation.
 * AUTH_MODE=strict — OAuth2 Resource Server with Entra ID JWT validation.
 *                    Fails fast at startup if ENTRA_TENANT_ID or ENTRA_AUDIENCE is missing.
 *
 * Note: authorization (scope enforcement) is handled at the controller level via ScopeExtractor,
 * not via Spring Security method security, to keep the dev/strict branching logic in one place.
 */
@Configuration
@EnableWebSecurity
public class SecurityConfig {

    private static final Logger log = LoggerFactory.getLogger(SecurityConfig.class);

    @Value("${app.auth-mode:dev}")
    private String authMode;

    @Value("${app.entra.tenant-id:}")
    private String entraTenantId;

    @Value("${app.entra.audience:}")
    private String entraAudience;

    @Bean
    public SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        // Disable CSRF — stateless REST API
        http.csrf(AbstractHttpConfigurer::disable);

        // Stateless — no HTTP session
        http.sessionManagement(sm -> sm.sessionCreationPolicy(SessionCreationPolicy.STATELESS));

        if ("dev".equalsIgnoreCase(authMode)) {
            log.warn("AUTH_MODE=dev: JWT validation is DISABLED. Do not use in production.");
            http.authorizeHttpRequests(auth -> auth.anyRequest().permitAll());
        } else {
            // Strict mode: validate Entra ID JWT
            validateEntraConfig();
            String issuerUri = "https://login.microsoftonline.com/" + entraTenantId + "/v2.0";

            http.authorizeHttpRequests(auth -> auth.anyRequest().authenticated());
            http.oauth2ResourceServer(oauth2 -> oauth2.jwt(jwt -> jwt.decoder(buildJwtDecoder(issuerUri))));
        }

        return http.build();
    }

    private JwtDecoder buildJwtDecoder(String issuerUri) {
        NimbusJwtDecoder decoder = JwtDecoders.fromIssuerLocation(issuerUri);

        OAuth2TokenValidator<Jwt> audienceValidator = token -> {
            if (token.getAudience().contains(entraAudience)) {
                return org.springframework.security.oauth2.core.OAuth2TokenValidatorResult.success();
            }
            return org.springframework.security.oauth2.core.OAuth2TokenValidatorResult.failure(
                    new org.springframework.security.oauth2.core.OAuth2Error(
                            "invalid_token",
                            "Token audience does not include: " + entraAudience,
                            null
                    )
            );
        };

        OAuth2TokenValidator<Jwt> withIssuer = JwtValidators.createDefaultWithIssuer(issuerUri);
        OAuth2TokenValidator<Jwt> combined = new DelegatingOAuth2TokenValidator<>(withIssuer, audienceValidator);
        decoder.setJwtValidator(combined);

        return decoder;
    }

    /**
     * Fail-fast: if strict mode is configured without Entra credentials, throw at startup.
     */
    private void validateEntraConfig() {
        if (entraTenantId == null || entraTenantId.isBlank()) {
            throw new IllegalStateException(
                    "AUTH_MODE=strict requires ENTRA_TENANT_ID environment variable to be set.");
        }
        if (entraAudience == null || entraAudience.isBlank()) {
            throw new IllegalStateException(
                    "AUTH_MODE=strict requires ENTRA_AUDIENCE environment variable to be set.");
        }
        log.info("AUTH_MODE=strict: Entra ID issuer=https://login.microsoftonline.com/{}/v2.0, audience={}",
                entraTenantId, entraAudience);
    }
}
