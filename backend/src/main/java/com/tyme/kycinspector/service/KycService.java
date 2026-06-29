package com.tyme.kycinspector.service;

import com.tyme.kycinspector.domain.*;
import com.tyme.kycinspector.repository.KycRepository;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Optional;
import java.util.stream.Collectors;

@Service
public class KycService {

    private static final String PII_REDACTED = "•••• (PII — requires kyc.pii.read)";

    private final KycRepository kycRepository;

    public KycService(KycRepository kycRepository) {
        this.kycRepository = kycRepository;
    }

    /**
     * Returns all workflow summaries, filtered by optional criteria.
     * PII masking applied based on hasPii flag.
     */
    public List<OriginationSummary> search(
            String tenant,
            String channel,
            String status,
            boolean hasPii) {

        return kycRepository.loadAll().stream()
                .filter(w -> tenant == null || tenant.isBlank() || w.tenant().name().equalsIgnoreCase(tenant))
                .filter(w -> channel == null || channel.isBlank() || w.channel().name().equalsIgnoreCase(channel))
                .filter(w -> status == null || status.isBlank() || w.kycStatus().name().equalsIgnoreCase(status))
                .map(w -> summarize(w, hasPii))
                .collect(Collectors.toList());
    }

    /**
     * Returns a single workflow by workflowId with PII masking applied.
     */
    public Optional<OriginationWorkflow> getWorkflow(String workflowId, boolean hasPii) {
        return kycRepository.loadAll().stream()
                .filter(w -> w.workflowId().equals(workflowId))
                .findFirst()
                .map(w -> applyPiiMasking(w, hasPii));
    }

    // -------------------------------------------------------------------------
    // PII masking
    // -------------------------------------------------------------------------

    /**
     * If caller lacks kyc.pii.read, redact maskedEmail and maskedPhone.
     */
    OriginationWorkflow applyPiiMasking(OriginationWorkflow workflow, boolean hasPii) {
        if (hasPii) {
            return workflow;
        }
        Customer redacted = new Customer(
                workflow.customer().maskedName(),
                PII_REDACTED,
                PII_REDACTED,
                workflow.customer().country()
        );
        return new OriginationWorkflow(
                workflow.workflowId(),
                workflow.tenant(),
                workflow.channel(),
                workflow.kycStatus(),
                workflow.createdAt(),
                workflow.updatedAt(),
                redacted,
                workflow.steps(),
                workflow.components(),
                workflow.decision()
        );
    }

    private OriginationSummary summarize(OriginationWorkflow w, boolean hasPii) {
        return new OriginationSummary(
                w.workflowId(),
                w.tenant(),
                w.channel(),
                w.kycStatus(),
                w.customer().maskedName(),
                w.updatedAt(),
                w.decision() != null ? w.decision().code() : null
        );
    }
}
