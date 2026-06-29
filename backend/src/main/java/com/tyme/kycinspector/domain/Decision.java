package com.tyme.kycinspector.domain;

public record Decision(
        String code,
        DecisionAction action,
        String dmnTable,
        String evaluatedAt,
        String rationale
) {}
