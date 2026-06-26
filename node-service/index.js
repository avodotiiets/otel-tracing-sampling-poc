'use strict';

// node-service: simulates the Console BFF / UI entry point.
// GET /api/work  -> calls java-service /work, which calls go-service /work.
// This is the flow that SHOULD be sampled end-to-end.
//
// Spans you'll see for one /api/work request:
//   GET /api/work              (HTTP server span, auto)
//     └─ business-logic        (MANUAL span)
//          ├─ validate-request (MANUAL span, with attributes + event)
//          ├─ GET              (HTTP client span to java, auto + traceparent)
//          └─ enrich-response  (MANUAL span)
// ...plus the java-service and go-service spans nested underneath.

const express = require('express');
const http = require('http');
const { trace, SpanStatusCode } = require('@opentelemetry/api');

const app = express();
const PORT = process.env.PORT || 8083;
const JAVA_SERVICE_URL = process.env.JAVA_SERVICE_URL || 'http://localhost:8081';

// A named tracer for our manual spans.
const tracer = trace.getTracer('node-service');

// Small JSON GET over the http module so the HTTP instrumentation traces it
// and injects the traceparent header into the downstream call.
function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (_e) {
            resolve(data);
          }
        });
      })
      .on('error', reject);
  });
}

// Manual span example: track an input-validation step as its own span,
// with a custom attribute and an event.
function validateRequest() {
  const span = tracer.startSpan('validate-request');
  span.setAttribute('validation.rules_checked', 3);
  span.addEvent('validation passed');
  span.end();
}

// Manual span example: track shaping the response payload.
function enrichResponse(downstream) {
  const span = tracer.startSpan('enrich-response');
  const enriched = { service: 'node-service', entryPoint: true, calledDownstream: downstream };
  span.setAttribute('response.keys', Object.keys(enriched).length);
  span.end();
  return enriched;
}

app.get('/api/work', (req, res) => {
  // Manual span: demonstrates that custom spans are recorded even though only
  // the HTTP instrumentation is enabled. startActiveSpan makes it the active
  // context, so the manual children + the downstream HTTP client span all nest
  // underneath it.
  tracer.startActiveSpan('business-logic', async (span) => {
    try {
      validateRequest();
      const downstream = await getJson(`${JAVA_SERVICE_URL}/work`);
      const enriched = enrichResponse(downstream);
      span.setStatus({ code: SpanStatusCode.OK });
      res.json(enriched);
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: String(err) });
      res.status(502).json({ service: 'node-service', error: String(err) });
    } finally {
      span.end();
    }
  });
});

app.get('/healthz', (_req, res) => res.send('ok'));

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`node-service listening on :${PORT} -> java at ${JAVA_SERVICE_URL}`);
});
