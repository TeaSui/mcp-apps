package com.tyme.kycinspector.domain;

import java.util.List;

public record DecisionTrace(
        String workflowId,
        String dmnTable,
        String hitPolicy,
        List<DecisionInput> inputs,
        List<RuleTraceEntry> rules,
        String matchedRuleId,
        DecisionAction action,
        String code,
        boolean projected
) {}
