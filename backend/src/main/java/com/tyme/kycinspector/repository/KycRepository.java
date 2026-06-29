package com.tyme.kycinspector.repository;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tyme.kycinspector.domain.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.*;
import java.util.stream.Collectors;

@Repository
public class KycRepository {

    private static final Logger log = LoggerFactory.getLogger(KycRepository.class);

    // Step key to event type mapping (mirrors STEP_FOR_EVENT in TS)
    private static final Map<String, String> STEP_FOR_EVENT = Map.ofEntries(
            Map.entry("CONSENT_CAPTURED", "capture-tnc"),
            Map.entry("EMAIL_CAPTURED", "capture-email"),
            Map.entry("PHONE_CAPTURED", "capture-cellphone"),
            Map.entry("NATIONALITY_CAPTURED", "capture-personal-data"),
            Map.entry("ADDRESS_CAPTURED", "capture-address"),
            Map.entry("TAX_RESIDENCY_CAPTURED", "capture-fatca"),
            Map.entry("USERNAME_CAPTURED", "capture-username"),
            Map.entry("PASSCODE_CAPTURED", "capture-passcode"),
            Map.entry("DOCUMENT_SCANNED", "idv"),
            Map.entry("LIVENESS_ORIGINATION_CHECKED", "idv")
    );

    // Ordered list of steps: [key, label]
    private static final List<String[]> STEP_ORDER = List.of(
            new String[]{"capture-tnc", "T&C consent"},
            new String[]{"capture-email", "Email"},
            new String[]{"capture-cellphone", "Cellphone"},
            new String[]{"verify-cellphone", "OTP verification"},
            new String[]{"capture-personal-data", "Personal data / nationality"},
            new String[]{"capture-address", "Address"},
            new String[]{"capture-fatca", "FATCA / tax residency"},
            new String[]{"idv", "Identity & biometric (IDV)"},
            new String[]{"capture-username", "Username"},
            new String[]{"capture-passcode", "Passcode"}
    );

    private final JdbcTemplate jdbcTemplate;
    private final ObjectMapper objectMapper;

    // In-memory cache: null means not yet loaded
    private volatile List<OriginationWorkflow> cache;

    public KycRepository(JdbcTemplate jdbcTemplate, ObjectMapper objectMapper) {
        this.jdbcTemplate = jdbcTemplate;
        this.objectMapper = objectMapper;
    }

    /**
     * Loads all workflows. Refreshes in-memory cache on each call when cache is null.
     * Call invalidateCache() to force reload.
     */
    public List<OriginationWorkflow> loadAll() {
        if (cache != null) {
            return cache;
        }
        cache = fetchAndReconstruct();
        return cache;
    }

    public void invalidateCache() {
        cache = null;
    }

    // -------------------------------------------------------------------------
    // Internal: fetch rows, group by sessionId, reconstruct each workflow
    // -------------------------------------------------------------------------

    private List<OriginationWorkflow> fetchAndReconstruct() {
        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT type, payload FROM inbox WHERE payload IS NOT NULL"
        );

        Map<String, List<Evt>> bySession = new LinkedHashMap<>();
        for (Map<String, Object> row : rows) {
            try {
                String payloadStr = (String) row.get("payload");
                if (payloadStr == null) continue;

                Map<String, Object> obj = objectMapper.readValue(payloadStr, new TypeReference<>() {});
                Map<String, Object> detail = toMap(obj.get("detail"));
                Object sidObj = detail.get("sessionId");
                if (sidObj == null) continue;
                String sid = String.valueOf(sidObj);

                long time;
                Object timeObj = obj.get("time");
                if (timeObj instanceof Number num) {
                    time = num.longValue();
                } else if (timeObj instanceof String s) {
                    try {
                        time = Long.parseLong(s);
                    } catch (NumberFormatException e) {
                        try {
                            time = Instant.parse(s).toEpochMilli();
                        } catch (Exception ex) {
                            time = 0L;
                        }
                    }
                } else {
                    time = 0L;
                }

                // Event type: prefer row.type, fall back to obj.type
                String type = row.get("type") != null
                        ? String.valueOf(row.get("type"))
                        : String.valueOf(obj.getOrDefault("type", ""));

                bySession.computeIfAbsent(sid, k -> new ArrayList<>())
                         .add(new Evt(type, time, detail));
            } catch (Exception e) {
                log.warn("Skipping malformed payload row: {}", e.getMessage());
            }
        }

        return bySession.entrySet().stream()
                .map(entry -> reconstruct(entry.getKey(), entry.getValue()))
                .sorted(Comparator.comparing(w -> ((OriginationWorkflow) w).updatedAt()).reversed())
                .collect(Collectors.toList());
    }

    // -------------------------------------------------------------------------
    // reconstruct() — faithful port of the TypeScript function
    // -------------------------------------------------------------------------

    private OriginationWorkflow reconstruct(String sessionId, List<Evt> evts) {
        evts.sort(Comparator.comparingLong(e -> e.time));

        Map<String, Evt> byStep = new LinkedHashMap<>();
        String maskedEmail = null;
        String maskedPhone = null;
        String maskedName = null;
        String country = "—";
        String channelRaw = "SmartApp";
        List<String> screening = new ArrayList<>();
        ComponentStatus profiling = ComponentStatus.PENDING;
        ComponentStatus cdd = ComponentStatus.PENDING;
        ComponentStatus unicase = ComponentStatus.PENDING;
        List<Map<String, String>> aggregations = new ArrayList<>();
        boolean terminalProfile = false;

        for (Evt e : evts) {
            Map<String, Object> d = e.detail;

            // Track channel
            if (d.get("channel") instanceof String ch) {
                channelRaw = ch;
            }

            // Map event type to step key
            String stepKey = STEP_FOR_EVENT.get(e.type);
            if (stepKey != null) {
                // For idv, only the first event wins (DOCUMENT_SCANNED); LIVENESS is secondary
                if (!byStep.containsKey(stepKey) || !"LIVENESS_ORIGINATION_CHECKED".equals(e.type)) {
                    byStep.put(stepKey, e);
                }
            }

            switch (e.type) {
                case "EMAIL_CAPTURED" -> maskedEmail = maskEmail(str(d, "email"));
                case "PHONE_CAPTURED" -> maskedPhone = maskPhone(str(d, "dialCode"), str(d, "phoneNumber"));
                case "DOCUMENT_SCANNED" -> {
                    Map<String, Object> ocr = toMap(d.get("documentOCRData"));
                    String n = maskName(str(ocr, "firstName"), str(ocr, "lastName"));
                    if (n != null) maskedName = n;
                    String iso = str(ocr, "issuedCountryCode");
                    if (iso != null) country = iso;
                }
                case "SCREENING_EVENT_RESULT" -> {
                    List<Object> results = toList(d.get("results"));
                    for (Object r : results) {
                        Map<String, Object> rm = toMap(r);
                        String res = str(rm, "screeningResult");
                        if (res != null && !res.isBlank()) {
                            screening.add(res.toUpperCase());
                        }
                    }
                }
                case "PROFILING_EVENT_RESULT" -> {
                    List<Object> results = toList(d.get("result"));
                    if (!results.isEmpty()) {
                        Map<String, Object> r0 = toMap(results.get(0));
                        String r = str(r0, "profilingResult");
                        if (r != null) {
                            String ru = r.toUpperCase();
                            if ("PASS".equals(ru) || "LOW".equals(ru)) {
                                profiling = ComponentStatus.CLEAR;
                            } else if (!ru.isBlank()) {
                                profiling = ComponentStatus.REVIEW;
                            }
                        }
                    }
                }
                case "CDD_CAPTURED" -> cdd = mapComp(str(d, "status"));
                case "ATHENA_KYC_REVIEW_CASE", "ATHENA_CASE" -> unicase = ComponentStatus.REVIEW;
                case "INTERNAL_DECISION_PROCESSING" -> {
                    List<Object> aggs = toList(d.get("decisionAggregations"));
                    for (Object a : aggs) {
                        Map<String, Object> am = toMap(a);
                        String t = str(am, "type");
                        String s = str(am, "status");
                        if (t != null && s != null) {
                            Map<String, String> entry = new LinkedHashMap<>();
                            entry.put("type", t);
                            entry.put("status", s);
                            aggregations.add(entry);
                        }
                    }
                }
                case "PROFILE_CREATED", "ACCOUNT_CREATED" -> terminalProfile = true;
            }
        }

        // Screening from aggregations
        List<String> screeningFromAgg = aggregations.stream()
                .filter(a -> a.getOrDefault("type", "").startsWith("SCREENING"))
                .map(a -> a.getOrDefault("status", "").toUpperCase())
                .toList();
        List<String> allScreening = new ArrayList<>(screening);
        allScreening.addAll(screeningFromAgg);

        ComponentStatus screeningStatus;
        if (allScreening.isEmpty()) {
            screeningStatus = ComponentStatus.PENDING;
        } else if (allScreening.stream().anyMatch(s -> s.contains("MATCH") && !s.contains("NO_MATCH"))) {
            screeningStatus = ComponentStatus.HIT;
        } else {
            screeningStatus = ComponentStatus.CLEAR;
        }

        // Check aggregations for PROFILE_CREATED signal
        if (aggregations.stream().anyMatch(a -> "PROFILE".equals(a.get("type")) && "CREATED".equals(a.get("status")))) {
            terminalProfile = true;
        }

        // OTP verification: phone event's phoneStatus field
        Evt phoneEvt = byStep.get("capture-cellphone");
        boolean otpVerified = phoneEvt != null &&
                "VERIFIED".equalsIgnoreCase(str(phoneEvt.detail, "phoneStatus"));

        // Build steps
        List<WorkflowStep> steps = new ArrayList<>();
        for (String[] stepDef : STEP_ORDER) {
            String key = stepDef[0];
            String label = stepDef[1];

            if ("verify-cellphone".equals(key)) {
                steps.add(new WorkflowStep(
                        key, label,
                        otpVerified ? StepStatus.VERIFIED : StepStatus.PENDING,
                        Transport.REST,
                        phoneEvt != null ? Instant.ofEpochMilli(phoneEvt.time).toString() : null
                ));
            } else {
                Evt evt = byStep.get(key);
                steps.add(new WorkflowStep(
                        key, label,
                        evt != null ? mapStepStatus(str(evt.detail, "status")) : StepStatus.PENDING,
                        evt != null ? Transport.KAFKA : Transport.REST,
                        evt != null ? Instant.ofEpochMilli(evt.time).toString() : null
                ));
            }
        }

        // Build components
        String screeningDetail = allScreening.isEmpty()
                ? "Not yet run"
                : allScreening.size() + " check(s): " + String.join(", ", new LinkedHashSet<>(allScreening));
        String profilingDetail = profiling == ComponentStatus.PENDING ? "Not yet run" : "Result: " + profiling;
        String cddDetail = cdd == ComponentStatus.PENDING ? "Not yet run" : "Status: " + cdd;
        String unicaseDetail = unicase == ComponentStatus.REVIEW ? "Athena case raised" : "No case";

        List<AmlComponent> components = List.of(
                new AmlComponent("screening", "Sanctions / PEP screening", screeningStatus, screeningDetail),
                new AmlComponent("profiling", "Risk profiling", profiling, profilingDetail),
                new AmlComponent("cdd", "Customer due diligence", cdd, cddDetail),
                new AmlComponent("unicase", "UniCase (AML case)", unicase, unicaseDetail)
        );

        // Derive decision
        DerivedDecision derived = deriveDecision(terminalProfile, screeningStatus, steps, channelRaw, aggregations);

        // Timestamps
        long minTime = evts.stream().mapToLong(e -> e.time).min().orElse(0L);
        long maxTime = evts.stream().mapToLong(e -> e.time).max().orElse(0L);

        return new OriginationWorkflow(
                sessionId,
                deriveTenant(country),
                "KIOSK".equalsIgnoreCase(channelRaw) ? Channel.KIOSK : Channel.SMARTAPP,
                derived.kycStatus(),
                Instant.ofEpochMilli(minTime).toString(),
                Instant.ofEpochMilli(maxTime).toString(),
                new Customer(
                        maskedName != null ? maskedName : "—",
                        maskedEmail != null ? maskedEmail : "—",
                        maskedPhone != null ? maskedPhone : "—",
                        country
                ),
                steps,
                components,
                derived.decision()
        );
    }

    // -------------------------------------------------------------------------
    // PII masking — all masking happens in the repository layer
    // -------------------------------------------------------------------------

    static String maskEmail(String email) {
        if (email == null || !email.contains("@")) {
            return email != null ? "•••" : null;
        }
        int at = email.indexOf('@');
        String user = email.substring(0, at);
        String domain = email.substring(at + 1);
        return user.charAt(0) + "•••@" + domain;
    }

    static String maskPhone(String dialCode, String number) {
        if (number == null) return null;
        String digits = number.replaceAll("\\D", "");
        String last2 = digits.length() >= 2 ? digits.substring(digits.length() - 2) : digits;
        String dial = dialCode != null ? dialCode : "";
        return (dial + " •• ••• ••" + last2).strip();
    }

    static String maskName(String first, String last) {
        String f = (first != null && !first.isEmpty()) ? first.charAt(0) + "•••" : "";
        String l = (last != null && !last.isEmpty()) ? last.charAt(0) + "•••" : "";
        String out = (f + " " + l).strip();
        return out.isEmpty() ? null : out;
    }

    // -------------------------------------------------------------------------
    // Step / component status mappers
    // -------------------------------------------------------------------------

    static StepStatus mapStepStatus(String raw) {
        if (raw == null) return StepStatus.PENDING;
        return switch (raw.toUpperCase()) {
            case "VERIFIED", "PASSED", "SUCCESS" -> StepStatus.VERIFIED;
            case "CAPTURED", "CAPTURED_LOCAL_CITIZEN", "CAPTURED_FOREIGNER" -> StepStatus.CAPTURED;
            case "FAILED", "COMPONENT_EXPIRED", "COMPONENT_EXITED" -> StepStatus.FAILED;
            default -> StepStatus.CAPTURED; // non-null but unrecognized → CAPTURED
        };
    }

    static ComponentStatus mapComp(String raw) {
        if (raw == null || raw.isBlank()) return ComponentStatus.PENDING;
        return switch (raw.toUpperCase()) {
            case "PASSED", "CLEAR", "NO_MATCH" -> ComponentStatus.CLEAR;
            case "MATCH", "HIT" -> ComponentStatus.HIT;
            case "FAILED", "ERROR" -> ComponentStatus.ERROR;
            case "" -> ComponentStatus.PENDING;
            default -> ComponentStatus.REVIEW;
        };
    }

    // -------------------------------------------------------------------------
    // Tenant / decision derivation
    // -------------------------------------------------------------------------

    static Tenant deriveTenant(String country) {
        if (country != null && country.toUpperCase().startsWith("ZA")) {
            return Tenant.GOTYME_SA;
        }
        return Tenant.GOTYME_PH;
    }

    static DerivedDecision deriveDecision(
            boolean terminalProfile,
            ComponentStatus screeningStatus,
            List<WorkflowStep> steps,
            String channelRaw,
            List<Map<String, String>> aggregations) {

        String table = "origination_" +
                ("KIOSK".equalsIgnoreCase(channelRaw) ? "kiosk" : "smart_app") +
                " (reconstructed from events)";

        boolean anyFailed = steps.stream().anyMatch(s -> s.status() == StepStatus.FAILED);
        boolean allDone = steps.stream().allMatch(s ->
                s.status() == StepStatus.CAPTURED || s.status() == StepStatus.VERIFIED);

        if (terminalProfile) {
            return new DerivedDecision(
                    KycStatus.APPROVED,
                    new Decision("CS-ORI-APPROVE-01", DecisionAction.APPROVE, table, null,
                            "Profile/account created — onboarding completed.")
            );
        }
        if (screeningStatus == ComponentStatus.HIT) {
            return new DerivedDecision(
                    KycStatus.MANUAL_REVIEW,
                    new Decision("CS-ORI-REFER-04", DecisionAction.REFER, table, null,
                            "Screening watchlist MATCH — routed to manual AML review.")
            );
        }
        if (anyFailed && !allDone) {
            return new DerivedDecision(KycStatus.IN_PROGRESS, null);
        }
        if (allDone) {
            return new DerivedDecision(
                    KycStatus.DECISION_PENDING,
                    new Decision("CS-ORI-PENDING-00", DecisionAction.PENDING, table, null,
                            "All steps complete; awaiting final aggregation/decision.")
            );
        }
        return new DerivedDecision(KycStatus.IN_PROGRESS, null);
    }

    // -------------------------------------------------------------------------
    // Helper records and utility methods
    // -------------------------------------------------------------------------

    record Evt(String type, long time, Map<String, Object> detail) {}

    record DerivedDecision(KycStatus kycStatus, Decision decision) {}

    @SuppressWarnings("unchecked")
    private static Map<String, Object> toMap(Object o) {
        if (o instanceof Map<?, ?> m) {
            return (Map<String, Object>) m;
        }
        return Collections.emptyMap();
    }

    @SuppressWarnings("unchecked")
    private static List<Object> toList(Object o) {
        if (o instanceof List<?> l) {
            return (List<Object>) l;
        }
        return Collections.emptyList();
    }

    private static String str(Map<String, Object> map, String key) {
        Object v = map.get(key);
        if (v == null) return null;
        String s = String.valueOf(v);
        return s.isBlank() ? null : s;
    }
}
