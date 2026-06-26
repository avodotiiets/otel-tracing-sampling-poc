#!/usr/bin/env bash
# Sends one request to each entry point so you can compare what gets traced.
#
#   node /api/work   -> node -> java -> go   => SAMPLED   (trace appears)
#   java /work       -> java -> go           => NOT sampled (no trace)
#   go   /work       -> go                   => NOT sampled (no trace)
set -euo pipefail

echo "== 1) node-service entry (SHOULD be sampled: node -> java -> go) =="
curl -s http://localhost:8083/api/work; echo

echo "== 2) java-service entry (should NOT be sampled: java -> go) =="
curl -s http://localhost:8081/work; echo

echo "== 3) go-service entry (should NOT be sampled: go only) =="
curl -s http://localhost:8082/work; echo

echo
echo "Now open Grafana -> Explore -> Tempo and run TraceQL '{}' (last 1h)."
echo "You should see traces rooted at node-service only."
