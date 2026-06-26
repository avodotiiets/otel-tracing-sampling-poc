package main

// go-service: the leaf of the PoC chain (node -> java -> go).
//
// Sampling is built from OTEL_TRACES_SAMPLER (set in docker-compose.yml).
// Default is parentbased_always_off: go-service NEVER originates a sampled
// trace; it only records spans when it inherits a sampled parent (i.e. when
// the request started at node-service and the traceparent says sampled=1).

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
)

// Tracer used for manual spans (the HTTP server span itself comes from otelhttp).
var tracer = otel.Tracer("go-service")

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// samplerFromEnv mirrors the standard OTEL_TRACES_SAMPLER values so the Go
// service behaves the same way as the Node SDK and the Java agent.
func samplerFromEnv() sdktrace.Sampler {
	switch os.Getenv("OTEL_TRACES_SAMPLER") {
	case "always_on":
		return sdktrace.AlwaysSample()
	case "always_off":
		return sdktrace.NeverSample()
	case "parentbased_always_on":
		return sdktrace.ParentBased(sdktrace.AlwaysSample())
	default: // parentbased_always_off (and unset) -> never originate a trace
		return sdktrace.ParentBased(sdktrace.NeverSample())
	}
}

func initTracer(ctx context.Context) (*sdktrace.TracerProvider, error) {
	// Endpoint + insecure flag are read from OTEL_EXPORTER_OTLP_ENDPOINT.
	exporter, err := otlptracegrpc.New(ctx)
	if err != nil {
		return nil, err
	}

	serviceName := getenv("OTEL_SERVICE_NAME", "go-service")
	res, err := resource.New(ctx, resource.WithAttributes(attribute.String("service.name", serviceName)))
	if err != nil {
		return nil, err
	}

	tp := sdktrace.NewTracerProvider(
		sdktrace.WithSampler(samplerFromEnv()),
		sdktrace.WithBatcher(exporter, sdktrace.WithBatchTimeout(time.Second)),
		sdktrace.WithResource(res),
	)
	otel.SetTracerProvider(tp)
	otel.SetTextMapPropagator(propagation.NewCompositeTextMapPropagator(
		propagation.TraceContext{},
		propagation.Baggage{},
	))
	return tp, nil
}

func workHandler(w http.ResponseWriter, r *http.Request) {
	// r.Context() carries the SERVER span created by otelhttp, so the manual
	// spans below nest underneath it.
	ctx := r.Context()

	queryDatabase(ctx)
	renderJSON(ctx, w)
}

// Manual span: simulate a DB query as its own span with attributes + an event.
func queryDatabase(ctx context.Context) {
	_, span := tracer.Start(ctx, "query-database")
	defer span.End()
	span.SetAttributes(
		attribute.String("db.system", "mock"),
		attribute.Int("db.rows_returned", 42),
	)
	span.AddEvent("query executed")
	time.Sleep(15 * time.Millisecond) // simulate query latency
}

// Manual span: simulate serializing the response body.
func renderJSON(ctx context.Context, w http.ResponseWriter) {
	_, span := tracer.Start(ctx, "render-json")
	defer span.End()
	span.SetAttributes(attribute.String("response.format", "json"))
	time.Sleep(5 * time.Millisecond)
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprint(w, `{"service":"go-service","work":"done"}`)
}

func main() {
	ctx := context.Background()

	tp, err := initTracer(ctx)
	if err != nil {
		log.Fatalf("failed to init tracer: %v", err)
	}
	defer func() {
		_ = tp.Shutdown(context.Background())
	}()

	mux := http.NewServeMux()
	// otelhttp.NewHandler creates the SERVER span and extracts the incoming
	// traceparent so the sampling decision is inherited from the caller.
	mux.Handle("/work", otelhttp.NewHandler(http.HandlerFunc(workHandler), "GET /work"))
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "ok")
	})

	port := getenv("PORT", "8082")
	srv := &http.Server{Addr: ":" + port, Handler: mux}

	go func() {
		log.Printf("go-service listening on :%s (sampler=%s)", port, getenv("OTEL_TRACES_SAMPLER", "parentbased_always_off"))
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutdownCtx)
}
