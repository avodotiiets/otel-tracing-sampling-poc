# ---- build stage --------------------------------------------------------
FROM golang:1.22 AS build
WORKDIR /src
COPY go.mod ./
COPY main.go ./
# go mod tidy resolves transitive deps and generates go.sum at build time.
RUN go mod tidy && CGO_ENABLED=0 go build -o /bin/go-service .

# ---- run stage ----------------------------------------------------------
FROM gcr.io/distroless/static-debian12
COPY --from=build /bin/go-service /go-service
ENV PORT=8082
EXPOSE 8082
ENTRYPOINT ["/go-service"]
