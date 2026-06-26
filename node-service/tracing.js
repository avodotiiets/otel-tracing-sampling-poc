'use strict';

// OpenTelemetry bootstrap. Loaded via `node --require ./tracing.js` BEFORE the
// app code, so the HTTP instrumentation can patch the http module first.
//
// The sampler is built from the OTEL_TRACES_SAMPLER env var so you can change
// sampling behaviour from docker-compose.yml without touching code.
// For this service the default is `parentbased_always_on`: because node-service
// is the UI entry point, every trace that STARTS here is sampled, and that
// decision propagates downstream (java + go inherit it via the traceparent).
//
// INSTRUMENTATION POLICY: we deliberately register ONLY the HTTP instrumentation
// (incoming server spans + outgoing client spans + traceparent propagation).
// We do NOT use getNodeAutoInstrumentations(), which would also turn on express
// middleware spans, fs (`readFileSync`), dns, and net (`tcp.connect`) — all noise
// for this PoC. Any spans you create manually with the tracer API still appear;
// manual spans are not instrumentation and are never filtered out.

const { NodeSDK } = require('@opentelemetry/sdk-node');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
const {
  ParentBasedSampler,
  AlwaysOnSampler,
  AlwaysOffSampler,
  TraceIdRatioBasedSampler,
} = require('@opentelemetry/sdk-trace-base');

function buildSampler() {
  const name = process.env.OTEL_TRACES_SAMPLER || 'parentbased_always_on';
  const arg = parseFloat(process.env.OTEL_TRACES_SAMPLER_ARG || '1');
  switch (name) {
    case 'always_on':
      return new AlwaysOnSampler();
    case 'always_off':
      return new AlwaysOffSampler();
    case 'traceidratio':
      return new TraceIdRatioBasedSampler(arg);
    case 'parentbased_always_off':
      return new ParentBasedSampler({ root: new AlwaysOffSampler() });
    case 'parentbased_traceidratio':
      return new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(arg) });
    case 'parentbased_always_on':
    default:
      return new ParentBasedSampler({ root: new AlwaysOnSampler() });
  }
}

// Don't trace the exporter's own POSTs to Tempo (would create a feedback loop
// of export spans). Ignore outgoing requests to the OTLP endpoint.
function ignoreOutgoingRequestHook(options) {
  const host = options.hostname || options.host || '';
  const path = options.path || '';
  return host.includes('tempo') || path.includes('/v1/traces');
}

// Service name comes from OTEL_SERVICE_NAME; OTLP endpoint from
// OTEL_EXPORTER_OTLP_ENDPOINT (the HTTP exporter appends /v1/traces).
const sdk = new NodeSDK({
  traceExporter: new OTLPTraceExporter(),
  sampler: buildSampler(),
  instrumentations: [
    new HttpInstrumentation({ ignoreOutgoingRequestHook }),
  ],
});

sdk.start();
// eslint-disable-next-line no-console
console.log(`[tracing] started, http-only, sampler=${process.env.OTEL_TRACES_SAMPLER || 'parentbased_always_on'}`);

process.on('SIGTERM', () => {
  sdk.shutdown().finally(() => process.exit(0));
});
