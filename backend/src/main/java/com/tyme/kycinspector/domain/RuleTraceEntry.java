package com.tyme.kycinspector.domain;

public record RuleTraceEntry(
        String id,
        String when,
        String then,
        RuleOutcome outcome
) {}
