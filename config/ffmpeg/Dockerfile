# Build with: docker build -t matthewcpp/framework64_ffmpeg_encode .
# Used by the asset pipeline to encode videos. Arguments passed to `docker run` are forwarded to ffmpeg.

ARG ALPINE_VERSION=3.22

FROM alpine:${ALPINE_VERSION}

RUN apk add --no-cache ffmpeg

ENTRYPOINT ["ffmpeg"]
