package com.tyme.kycinspector.domain;

public record Customer(
        String maskedName,
        String maskedEmail,
        String maskedPhone,
        String country
) {}
