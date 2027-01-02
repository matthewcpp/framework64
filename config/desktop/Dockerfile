# Build with: docker build -t matthewcpp/framework64_desktop .
# On Apple silicon: docker build -t matthewcpp/framework64_desktop --platform linux/amd64 .

# Note: we use noble here due to failures with later LTS versions on Apple silicon
FROM ubuntu:noble

ENV FW64_DOCKER_CONTAINER="desktop"

ARG NODE_MAJOR_VERSION=24

RUN apt-get update && \
    DEBIAN_FRONTEND="noninteractive" apt-get install -y fluidsynth ffmpeg && \
    # runtime libraries of ffmpeg's libvorbis encoder
    apt-get install -y libogg0 libvorbis0a libvorbisenc2 && \
    \
    apt-get install -y ca-certificates curl gnupg && \
    mkdir -p /etc/apt/keyrings && \
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg && \
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR_VERSION}.x nodistro main" | tee /etc/apt/sources.list.d/nodesource.list && \
    apt-get update && apt-get install -y nodejs && \
    rm -rf /var/lib/apt/lists/* 

