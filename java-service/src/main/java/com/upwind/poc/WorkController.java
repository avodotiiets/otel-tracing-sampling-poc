package com.upwind.poc;

import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestTemplate;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Middle hop in the PoC chain: node-service -> java-service -> go-service.
 *
 * The HTTP server span and the outbound RestTemplate client span are produced
 * automatically by the OpenTelemetry Java agent. On top of that, this class
 * shows how to create MANUAL spans via the OpenTelemetry API to track specific
 * actions ("validate-request", "build-response"). The agent registers the
 * global OpenTelemetry instance, so GlobalOpenTelemetry.getTracer(...) returns
 * a working tracer at runtime.
 */
@RestController
public class WorkController {
    //region members
    private final RestTemplate restTemplate;
    private final String goServiceUrl;
    private final Tracer tracer;
    //endregion

    public WorkController(RestTemplate restTemplate,
                          @Value("${GO_SERVICE_URL:http://localhost:8082}") String goServiceUrl) {
        this.restTemplate = restTemplate;
        this.goServiceUrl = goServiceUrl;
        this.tracer = GlobalOpenTelemetry.getTracer("java-service");
    }

    //region public methods
    @GetMapping("/work")
    public Map<String, Object> work() {
        validateRequest();
        String downstreamResponse = restTemplate.getForObject(goServiceUrl + "/work", String.class);
        Map<String, Object> retVal = buildResponse(downstreamResponse);
        return retVal;
    }

    @GetMapping("/healthz")
    public String healthz() {
        return "ok";
    }
    //endregion

    //region private methods
    // Manual span: track a "validate" step with a custom attribute + event.
    private void validateRequest() {
        Span span = tracer.spanBuilder("validate-request").startSpan();
        try (Scope scope = span.makeCurrent()) {
            span.setAttribute("validation.rules_checked", 3);
            sleepQuietly(10);
            span.addEvent("validation passed");
        } finally {
            span.end();
        }
    }

    // Manual span: track building the response payload.
    private Map<String, Object> buildResponse(String downstreamResponse) {
        Span span = tracer.spanBuilder("build-response").startSpan();
        try (Scope scope = span.makeCurrent()) {
            Map<String, Object> retVal = new LinkedHashMap<>();
            retVal.put("service", "java-service");
            retVal.put("calledDownstream", downstreamResponse);
            span.setAttribute("response.fields", retVal.size());
            return retVal;
        } finally {
            span.end();
        }
    }

    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
    //endregion
}
