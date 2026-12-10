# Stage 1: Link the assembly core and the password hashing library statically.
FROM debian:bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends binutils gcc libc6-dev libargon2-dev file && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY build.sh ./
COPY src/ ./src/

RUN bash build.sh --strip && ls -lh /src/asmblog

# Stage 2: The statically linked binary runs from scratch.
FROM scratch

COPY --from=builder /src/asmblog /asmblog

WORKDIR /site
EXPOSE 8080

ENTRYPOINT ["/asmblog"]
CMD ["serve", "-d", "/site"]
