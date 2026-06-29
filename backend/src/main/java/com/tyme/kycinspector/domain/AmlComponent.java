package com.tyme.kycinspector.domain;

public record AmlComponent(
        String key,
        String label,
        ComponentStatus status,
        String detail
) {}
