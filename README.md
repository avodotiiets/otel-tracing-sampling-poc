# Distributed Tracing PoC — parent-based sampling across Node, Java & Go

A minimal, runnable proof-of-concept for the tracing design (see
`console-api/docs/tracing-design.md`). It demonstrates the core idea end to end:

> **The sampling decision is made once, at the entry service, and inherited by
> every downstream service via the W3C `traceparent` header.**

Concretely: a request that **starts at `node-service`** (our stand-in for the
Console UI / `console-api`) is traced across all three services. A request that
starts at `java-service` or `go-service` is **not** traced at all.

## What's in here

| Service | Lang | Role | `OTEL_TRACES_SAMPLER` | Instrumentation |
|---|---|---|---|---|
| `node-service` | Node 20 / Express | UI entry point (BFF) | `parentbased_always_on` | OTel SDK + auto-instrumentation |
| `java-service` | Java 21 / Spring Boot | middle hop | `parentbased_always_off` | OTel Java **agent** (`-javaagent`) |
| `go-service` | Go 1.22 / net/http | leaf | `parentbased_always_off` | OTel SDK + `otelhttp` |
| `tempo` | Grafana Tempo | trace backend (local storage) | — | — |
| `grafana` | Grafana | trace visualization (TraceQL) | — | — |

### Request flow

```
                         ┌──────────────► SAMPLED end-to-end
                         │
  curl :8083/api/work    │   node-service ──(traceparent sampled=1)──► java-service ──► go-service
  (node is the root) ────┘   parentbased_always_on        parentbased_always_off   parentbased_always_off
                                                            (inherits sampled=1)    (inherits sampled=1)

  curl :8081/work        ─►  java-service ──(traceparent sampled=0)──► go-service     ⟶ NOT sampled
  (java is the root)         parentbased_always_off  → root says "no"

  curl :8082/work        ─►  go-service                                               ⟶ NOT sampled
  (go is the root)           parentbased_always_off  → root says "no"
```

All three services export traces over OTLP **directly to Tempo** (in production
you'd put an OpenTelemetry Collector in between — omitted here to keep the PoC
small, and not needed because we use head/parent-based sampling, not tail sampling).

## Prerequisites

- Docker + Docker Compose (Docker Desktop is fine)
- Ports free on your machine: `3000` (Grafana), `3200`/`4317`/`4318` (Tempo),
  `8081` (java), `8082` (go), `8083` (node)

That's it — Node, Java, and Go all build inside Docker, so you don't need any of
those toolchains installed locally.

## Run it

From this `tracing-poc/` directory:

```bash
docker compose up --build
```

The first build downloads the Java/Go/Node base images, the OTel Java agent, and
Go modules, so give it a few minutes. When it's up you'll see all five services
logging. (Tip: add `-d` to run detached.)

## Generate traffic

In another terminal:

```bash
./scripts/generate-traffic.sh
```

or manually:

```bash
curl localhost:8083/api/work   # node -> java -> go   (SAMPLED)
curl localhost:8081/work       # java -> go           (NOT sampled)
curl localhost:8082/work       # go only              (NOT sampled)
```

## View traces in Grafana

1. Open **http://localhost:3000** (anonymous access is enabled; if asked, user
   `admin` / password `admin`).
2. Left nav → **Explore** → pick the **Tempo** data source (pre-provisioned).
3. In the **TraceQL** tab, run `{}` (or use **Search**) with the time range set
   to *Last 1 hour*, then **Run query**.

You should see (give it a few seconds for the batch exporter to flush):

- ✅ **A trace rooted at `node-service`** containing spans from all three
  services — `node-service` → `java-service` → `go-service`. Click it to see the
  per-hop timing waterfall.
- ❌ **No traces** for the `java-service`-entry or `go-service`-entry requests —
  proving the parent-based rule drops anything that doesn't originate at node.

Useful TraceQL queries:

```
{ }                                  # everything (should be node-rooted only)
{ resource.service.name = "node-service" }
{ resource.service.name = "go-service" }   # only matches when reached via node
```

## Access & explore the trace data

Two ways: **Grafana Explore** (visual) or the **Tempo HTTP API** (scripting).

### Grafana Explore (TraceQL)

Explore → **Tempo** → **TraceQL** (or the **Search** tab):

```
{ }                                              # all traces
{ resource.service.name = "node-service" }       # by service
{ duration > 50ms }                               # slow ones
{ status = error }                                # errors
```

Click a trace to open the **span waterfall** — the per-hop timing view across
`node-service → java-service → go-service`, which is the whole point of the PoC:
you can see exactly where time was spent at each hop.

### Tempo HTTP API (no Grafana)

```bash
# Search recent traces (TraceQL)
curl -s "http://localhost:3200/api/search?q=%7B%7D&limit=20" | jq

# Fetch one full trace by ID
curl -s "http://localhost:3200/api/traces/<TRACE_ID>" | jq
```

## How to control sampling

Sampling is driven entirely by the **`OTEL_TRACES_SAMPLER`** env var per service
in `docker-compose.yml`. The standard values:

| Value | Meaning |
|---|---|
| `always_on` | sample everything (ignores parent) |
| `always_off` | sample nothing (ignores parent) |
| `parentbased_always_on` | if a parent exists, obey it; **if root, sample** |
| `parentbased_always_off` | if a parent exists, obey it; **if root, drop** |
| `parentbased_traceidratio` (+ `OTEL_TRACES_SAMPLER_ARG=0.1`) | obey parent; if root, sample N% |

The PoC's rule = **only `node-service` has a "yes"-capable root sampler**; every
other service is `parentbased_always_off`. After editing, re-run
`docker compose up --build`.

Try these experiments:

- **Stop tracing node traffic:** set `node-service` → `OTEL_TRACES_SAMPLER=parentbased_always_off`.
  Now `curl :8083/api/work` produces no trace (node is root and says "no").
- **Start tracing java-origin traffic:** set `java-service` →
  `OTEL_TRACES_SAMPLER=parentbased_always_on`. Now `curl :8081/work` is traced
  (java → go), but `curl :8083/api/work` is *still* traced because node already
  decided "yes" and java inherits it.
- **Sample only 10% of node traffic:** set `node-service` →
  `OTEL_TRACES_SAMPLER=parentbased_traceidratio` and `OTEL_TRACES_SAMPLER_ARG=0.1`.
  Fire `:8083/api/work` ~20 times; roughly 2 traces appear, each still complete
  across all three services.

## Stop / clean up

```bash
docker compose down          # stop containers
docker compose down -v        # also remove volumes (traces are ephemeral anyway)
```

## Notes & caveats

- **This is a PoC, not production.** Tempo uses local (in-container, ephemeral)
  storage and a 1-hour retention; there is no collector, no auth, no TLS.
- **Trace appears a few seconds after the request** — the batch span processors
  flush on an interval (set to ~1s here).
- **Why no trace at all for java/go entry?** When the root sampler says "no", the
  SDK still creates a non-recording span and still propagates a `traceparent`
  with the sampled flag `0`. Downstream `parentbased_*` services see "parent not
  sampled" and also drop — so nothing is ever stored. That's the intended result.
- **Local Go import errors in an IDE** are expected before the first build; the
  modules are fetched inside the Docker build (`go mod tidy`).

## Which spans get produced (and how to change it)

Tracing has two sources of spans: **instrumentation** (automatic, per library)
and **manual spans** you create in code. They're configured independently per
service:

- **node-service** registers **only `@opentelemetry/instrumentation-http`** (see
  `tracing.js`) — so you get incoming HTTP server spans + outgoing HTTP client
  spans + context propagation, and nothing else. We intentionally do *not* use
  `getNodeAutoInstrumentations()`, which would also emit express-middleware
  spans (`middleware - query`, `expressInit`, `request handler`), `fs`
  (`readFileSync`), `dns`, and `net` (`tcp.connect`) noise. To add another
  library later, register its instrumentation explicitly in the `instrumentations`
  array. `index.js` also creates a **manual** `business-logic` span to show that
  custom spans always appear regardless of which instrumentations are enabled.
- **java-service** uses the OTel Java agent, trimmed to HTTP-only via env vars in
  `docker-compose.yml`: `OTEL_INSTRUMENTATION_COMMON_DEFAULT_ENABLED=false` turns
  everything off, then `..._SERVLET_ENABLED`, `..._TOMCAT_ENABLED`,
  `..._SPRING_WEBMVC_ENABLED` (inbound server span + route name) and
  `..._HTTP_URL_CONNECTION_ENABLED` (outbound client span) are re-enabled. Manual
  spans created via the OTel API (`GlobalOpenTelemetry.getTracer`) are unaffected
  and still export.
- **go-service** is explicit by construction — it only wires `otelhttp`, so it
  already produces just the HTTP server span (plus any manual spans you add).

## Troubleshooting

**"I only see `fs` / `readFileSync` or express-middleware spans."**
That's the kitchen-sink auto-instrumentation. node-service is now HTTP-only (see
above). Rebuild so the change is picked up:

```bash
docker compose up --build node-service
```

Then verify the chain end to end:

```bash
# 1. node actually reaches java and go (expect nested JSON, not a 502)
curl -s localhost:8083/api/work | jq

# 2. each service logged a clean startup
docker compose logs node-service | grep tracing   # "[tracing] started ..."
docker compose logs java-service | tail -n 5       # Spring "Started ... on 8081"
docker compose logs go-service  | tail -n 5        # "go-service listening on :8082"
```

In Grafana → Explore → Tempo, search `{}` (last 15m) — you should now see a
trace named like `GET /api/work` rooted at `node-service` with `java-service`
and `go-service` spans nested under it. Useful filters:

```
{ resource.service.name = "node-service" }
{ name = "GET /api/work" }
```

If you see the `node-service` span but **not** java/go underneath, the issue is
downstream propagation/export, not the fs noise — check `docker compose logs
java-service go-service` for OTLP export errors and confirm
`OTEL_EXPORTER_OTLP_ENDPOINT` points at `http://tempo:4317`.
