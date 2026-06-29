package com.tyme.kycinspector.controller;

import com.tyme.kycinspector.domain.DecisionTrace;
import com.tyme.kycinspector.domain.OriginationSummary;
import com.tyme.kycinspector.domain.OriginationWorkflow;
import com.tyme.kycinspector.service.DecisionService;
import com.tyme.kycinspector.service.KycService;
import com.tyme.kycinspector.service.ScopeExtractor;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Set;

@RestController
@RequestMapping("/api/originations")
public class KycController {

    private final KycService kycService;
    private final DecisionService decisionService;
    private final ScopeExtractor scopeExtractor;

    public KycController(KycService kycService, DecisionService decisionService, ScopeExtractor scopeExtractor) {
        this.kycService = kycService;
        this.decisionService = decisionService;
        this.scopeExtractor = scopeExtractor;
    }

    /**
     * GET /api/originations?tenant=&channel=&status=
     * Returns list of workflow summaries.
     * Requires: kyc.read scope.
     */
    @GetMapping
    public ResponseEntity<?> listOriginations(
            @RequestParam(required = false) String tenant,
            @RequestParam(required = false) String channel,
            @RequestParam(required = false) String status,
            HttpServletRequest request) {

        Set<String> scopes = scopeExtractor.extract(request);

        if (!scopes.contains("kyc.read")) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(ApiResponse.Error.of("FORBIDDEN", "Missing required scope: kyc.read"));
        }

        boolean hasPii = scopes.contains("kyc.pii.read");
        List<OriginationSummary> summaries = kycService.search(tenant, channel, status, hasPii);

        return ResponseEntity.ok(ApiResponse.Success.of(summaries));
    }

    /**
     * GET /api/originations/{workflowId}
     * Returns single workflow detail.
     * Requires: kyc.read scope.
     */
    @GetMapping("/{workflowId}")
    public ResponseEntity<?> getOrigination(
            @PathVariable String workflowId,
            HttpServletRequest request) {

        Set<String> scopes = scopeExtractor.extract(request);

        if (!scopes.contains("kyc.read")) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(ApiResponse.Error.of("FORBIDDEN", "Missing required scope: kyc.read"));
        }

        boolean hasPii = scopes.contains("kyc.pii.read");

        return kycService.getWorkflow(workflowId, hasPii)
                .map(wf -> ResponseEntity.ok((Object) ApiResponse.Success.of(wf)))
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(ApiResponse.Error.of("NOT_FOUND",
                                "Workflow not found: " + workflowId)));
    }

    /**
     * GET /api/originations/{workflowId}/decision
     * Returns DMN decision trace for a workflow.
     * Requires: kyc.read scope.
     */
    @GetMapping("/{workflowId}/decision")
    public ResponseEntity<?> getDecision(
            @PathVariable String workflowId,
            HttpServletRequest request) {

        Set<String> scopes = scopeExtractor.extract(request);

        if (!scopes.contains("kyc.read")) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(ApiResponse.Error.of("FORBIDDEN", "Missing required scope: kyc.read"));
        }

        boolean hasPii = scopes.contains("kyc.pii.read");

        return kycService.getWorkflow(workflowId, hasPii)
                .<ResponseEntity<?>>map(wf -> {
                    DecisionTrace trace = decisionService.evaluateDecision(wf);
                    return ResponseEntity.ok(ApiResponse.Success.of(trace));
                })
                .orElseGet(() -> ResponseEntity.status(HttpStatus.NOT_FOUND)
                        .body(ApiResponse.Error.of("NOT_FOUND",
                                "Workflow not found: " + workflowId)));
    }
}
