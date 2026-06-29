package com.tyme.kycinspector.domain;

public record WorkflowStep(
        String key,
        String label,
        StepStatus status,
        Transport transport,
        String updatedAt,
        String note
) {
    public WorkflowStep(String key, String label, StepStatus status, Transport transport, String updatedAt) {
        this(key, label, status, transport, updatedAt, null);
    }
}
