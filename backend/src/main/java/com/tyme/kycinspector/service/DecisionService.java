package com.tyme.kycinspector.service;

import com.tyme.kycinspector.domain.*;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Ports the DMN FIRST hit-policy table from domain.ts.
 * Rules are evaluated in order; the first matching rule wins.
 * All subsequent rules are marked NOT_EVALUATED.
 */
@Service
public class DecisionService {

    /**
     * Rule definition used internally.
     * Not exposed outside this class.
     */
    private record Rule(
            String id,
            String when,
            String then,
            DecisionAction action,
            String code
    ) {}

    private static final List<Rule> RULES = List.of(
            new Rule("R1",
                    "idv = FAILED OR cdd = ERROR",
                    "DECLINE — identity could not be verified",
                    DecisionAction.DECLINE,
                    "CS-ORI-DECLINE-09"),
            new Rule("R2",
                    "screening = HIT OR profiling = REVIEW",
                    "REFER — route to manual AML review (UniCase)",
                    DecisionAction.REFER,
                    "CS-ORI-REFER-04"),
            new Rule("R3",
                    "stepsComplete = false OR any component = PENDING",
                    "PENDING — awaiting steps / aggregation",
                    DecisionAction.PENDING,
                    "CS-ORI-PENDING-00"),
            new Rule("R4",
                    "screening = CLEAR AND profiling = CLEAR AND cdd = CLEAR AND idv = VERIFIED AND stepsComplete = true",
                    "APPROVE — low-risk, fully verified",
                    DecisionAction.APPROVE,
                    "CS-ORI-APPROVE-01"),
            new Rule("R5",
                    "otherwise (default)",
                    "REFER — manual review (no rule matched)",
                    DecisionAction.REFER,
                    "CS-ORI-REFER-04")
    );

    /**
     * Evaluates the DMN FIRST hit-policy table against the given workflow.
     * Returns a DecisionTrace with full rule audit trail.
     */
    public DecisionTrace evaluateDecision(OriginationWorkflow workflow) {
        // Build input environment
        String idvStatus = workflow.steps().stream()
                .filter(s -> "idv".equals(s.key()))
                .findFirst()
                .map(s -> s.status().name())
                .orElse("PENDING");

        boolean stepsComplete = workflow.steps().stream()
                .allMatch(s -> s.status() == StepStatus.CAPTURED || s.status() == StepStatus.VERIFIED);

        Map<String, String> env = Map.of(
                "idv", idvStatus,
                "screening", compStatus(workflow, "screening"),
                "profiling", compStatus(workflow, "profiling"),
                "cdd", compStatus(workflow, "cdd"),
                "unicase", compStatus(workflow, "unicase"),
                "stepsComplete", String.valueOf(stepsComplete)
        );

        // Build inputs list for trace
        List<DecisionInput> inputs = List.of(
                new DecisionInput("idv", "IDV step status", env.get("idv")),
                new DecisionInput("screening", "Screening status", env.get("screening")),
                new DecisionInput("profiling", "Profiling status", env.get("profiling")),
                new DecisionInput("cdd", "CDD status", env.get("cdd")),
                new DecisionInput("unicase", "UniCase status", env.get("unicase")),
                new DecisionInput("stepsComplete", "All steps complete", env.get("stepsComplete"))
        );

        String dmnTable = "origination_" +
                (workflow.channel() == Channel.KIOSK ? "kiosk" : "smart_app") +
                " (DMN evaluation)";

        // Evaluate FIRST hit-policy
        List<RuleTraceEntry> ruleTrace = new ArrayList<>();
        Rule matchedRule = null;

        for (Rule rule : RULES) {
            if (matchedRule != null) {
                // Already matched — remaining rules are NOT_EVALUATED
                ruleTrace.add(new RuleTraceEntry(rule.id(), rule.when(), rule.then(), RuleOutcome.NOT_EVALUATED));
                continue;
            }

            boolean matches = testRule(rule.id(), env);
            if (matches) {
                matchedRule = rule;
                ruleTrace.add(new RuleTraceEntry(rule.id(), rule.when(), rule.then(), RuleOutcome.MATCHED));
            } else {
                ruleTrace.add(new RuleTraceEntry(rule.id(), rule.when(), rule.then(), RuleOutcome.NOT_MATCHED));
            }
        }

        // R5 is the default — it always matches, so matchedRule should never be null
        if (matchedRule == null) {
            Rule fallback = RULES.get(RULES.size() - 1);
            matchedRule = fallback;
        }

        boolean projected = workflow.decision() == null ||
                !matchedRule.code().equals(workflow.decision().code());

        return new DecisionTrace(
                workflow.workflowId(),
                dmnTable,
                "FIRST",
                inputs,
                ruleTrace,
                matchedRule.id(),
                matchedRule.action(),
                matchedRule.code(),
                projected
        );
    }

    // -------------------------------------------------------------------------
    // Rule tests
    // -------------------------------------------------------------------------

    private boolean testRule(String ruleId, Map<String, String> env) {
        return switch (ruleId) {
            case "R1" -> "FAILED".equals(env.get("idv")) || "ERROR".equals(env.get("cdd"));
            case "R2" -> "HIT".equals(env.get("screening")) || "REVIEW".equals(env.get("profiling"));
            case "R3" -> !"true".equals(env.get("stepsComplete"))
                    || hasPending(env);
            case "R4" -> "CLEAR".equals(env.get("screening"))
                    && "CLEAR".equals(env.get("profiling"))
                    && "CLEAR".equals(env.get("cdd"))
                    && "VERIFIED".equals(env.get("idv"))
                    && "true".equals(env.get("stepsComplete"));
            case "R5" -> true; // default
            default -> false;
        };
    }

    private boolean hasPending(Map<String, String> env) {
        return "PENDING".equals(env.get("screening"))
                || "PENDING".equals(env.get("profiling"))
                || "PENDING".equals(env.get("cdd"))
                || "PENDING".equals(env.get("unicase"))
                || "PENDING".equals(env.get("idv"));
    }

    private String compStatus(OriginationWorkflow workflow, String key) {
        return workflow.components().stream()
                .filter(c -> key.equals(c.key()))
                .findFirst()
                .map(c -> c.status().name())
                .orElse("PENDING");
    }
}
