package com.tyme.kycinspector.controller;

import java.time.Instant;

/**
 * Standard API response envelopes per rules/patterns.md.
 *
 * Success: { "data": {...}, "meta": { "timestamp": "..." } }
 * Error:   { "error": { "code": "...", "message": "...", "details": [] } }
 */
public class ApiResponse {

    public record Success<T>(T data, Meta meta) {
        public static <T> Success<T> of(T data) {
            return new Success<>(data, new Meta(Instant.now().toString()));
        }
    }

    public record Error(ErrorDetail error) {
        public static Error of(String code, String message) {
            return new Error(new ErrorDetail(code, message, java.util.Collections.emptyList()));
        }
        public static Error of(String code, String message, java.util.List<Object> details) {
            return new Error(new ErrorDetail(code, message, details));
        }
    }

    public record Meta(String timestamp) {}

    public record ErrorDetail(String code, String message, java.util.List<Object> details) {}
}
