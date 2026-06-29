package com.tyme.kycinspector.domain;

public record OriginationSummary(
        String workflowId,
        Tenant tenant,
        Channel channel,
        KycStatus kycStatus,
        String maskedName,
        String updatedAt,
        String decisionCode
) {}
