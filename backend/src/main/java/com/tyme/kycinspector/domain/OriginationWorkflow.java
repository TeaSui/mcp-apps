package com.tyme.kycinspector.domain;

import java.util.List;

public record OriginationWorkflow(
        String workflowId,
        Tenant tenant,
        Channel channel,
        KycStatus kycStatus,
        String createdAt,
        String updatedAt,
        Customer customer,
        List<WorkflowStep> steps,
        List<AmlComponent> components,
        Decision decision
) {}
