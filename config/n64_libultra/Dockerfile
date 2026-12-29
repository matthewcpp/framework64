# Build with: docker build -t matthewcpp/framework64_n64_libultra .
# On Apple silicon: docker build -t matthewcpp/framework64_n64_libultra --platform linux/amd64 .


# Note: we use noble here due to failures with later LTS versions on Apple silicon

# Build stage for ffmpeg-hvqm2. Only the installed binaries are copied into the final image.
# libvorbis is enabled for encoding .ogg files (the recorded music test tracks), ffmpeg's own Vorbis encoder is
# experimental and stereo only.  Its runtime libraries are installed in the final image.
from ubuntu:noble AS ffmpeg-builder

RUN apt-get update && \
    DEBIAN_FRONTEND="noninteractive" apt-get install -y --no-install-recommends ca-certificates build-essential nasm pkg-config git zlib1g-dev libvorbis-dev && \
    rm -rf /var/lib/apt/lists/*

RUN git clone --depth 1 https://github.com/theogbob/ffmpeg-hvqm2.git /tmp/ffmpeg-hvqm2 && cd /tmp/ffmpeg-hvqm2/ffmpeg && \
    ./configure --prefix=/opt/ffmpeg-hvqm2 --enable-gpl --disable-autodetect --enable-zlib --enable-libvorbis --disable-ffplay --disable-doc && \
    make -j"$(nproc)" && \
    make install

from ubuntu:noble

ENV FW64_DOCKER_CONTAINER="n64_libultra"

ENV PATH=/opt/crashsdk/bin:/etc/n64/usr/sbin:/opt/ffmpeg-hvqm2/bin:${PATH}
ENV N64_LIBGCCDIR=/opt/crashsdk/lib/gcc/mips64-elf/12.2.0

ARG NODE_MAJOR_VERSION=24

# framework64 for package.json only - main - 06/29/2026
ARG FRAMEWORK64_GIT_REPO="https://raw.githubusercontent.com/matthewcpp/framework64"
ARG FRAMEWORK64_GIT_COMMIT=90e159c40242125ddf85f7aadc7b6abc10f761ae

# N64 General MIDI instrument bank used when building music banks
ARG N64_GM_URL="https://drive.google.com/uc?export=download&id=1QGQpquTUF-mGVRDu_uoso3srHg0JJyMy"
ARG N64_GM_SHA256=842d82e6e50c95962c1936bfbf2ccaf39f6d8ed72632efd046d6d470ded0f297
ENV FW64_N64_GM_DIR=/opt/framework64/n64_gm

WORKDIR /opt/crashsdk

#setup system libs
RUN apt-get update && \
    # install package dependencies
    dpkg --add-architecture i386 && apt-get update && \
    DEBIAN_FRONTEND="noninteractive" apt-get install -y wget gnupg software-properties-common unzip p7zip cabextract curl nano build-essential gdb-multiarch git flex bison pkg-config cmake && \
    echo "deb [trusted=yes] https://crashoveride95.github.io/apt ./" > /etc/apt/sources.list.d/crashoveride95.list && apt-get update && \
    apt-get install -y lib32z1 libc6:i386 && \
    apt-get install -y root-compatibility-environment && \
    apt-get install -y binutils-mips-n64 gcc-mips-n64 newlib-mips-n64 && \
    apt-get install -y n64sdk makemask libnustd libnusys libnaudio libhvq libhvqm libmus n64-demos nusys-demos kantan-demos rsp-tools tutorial-demos && \
    # audio tools used by the asset pipeline: tabledesign, vadpcm_enc (vadpcm-tools) and midicomp (n64-midi-tools)
    apt-get install -y vadpcm-tools n64-midi-tools && \
    # runtime libraries of ffmpeg's libvorbis encoder
    apt-get install -y libogg0 libvorbis0a libvorbisenc2 && \
    \
    apt-get install -y ca-certificates curl gnupg && \
    mkdir -p /etc/apt/keyrings && \
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg && \
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR_VERSION}.x nodistro main" | tee /etc/apt/sources.list.d/nodesource.list && \
    apt-get update && apt-get install -y nodejs && \
    rm -rf /var/lib/apt/lists/* 

COPY --from=ffmpeg-builder /opt/ffmpeg-hvqm2/bin /opt/ffmpeg-hvqm2/bin
# Fail the build if ffmpeg depends on a shared library missing from this image
RUN ! ldd /opt/ffmpeg-hvqm2/bin/ffmpeg /opt/ffmpeg-hvqm2/bin/ffprobe | grep "not found"

RUN mkdir /opt/framework64 && cd /opt/framework64 && wget ${FRAMEWORK64_GIT_REPO}/${FRAMEWORK64_GIT_COMMIT}/package.json && npm install

RUN curl -fL -o /tmp/n64_gm.tar.gz "${N64_GM_URL}" && \
    echo "${N64_GM_SHA256}  /tmp/n64_gm.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/n64_gm.tar.gz -C /opt/framework64 && \
    rm /tmp/n64_gm.tar.gz && \
    test -f ${FW64_N64_GM_DIR}/n64_gm.json

# Fail the build if any tool used by the audio pipeline is missing
RUN for tool in tabledesign vadpcm_enc vadpcm_dec qemu-irix ffmpeg; do \
        command -v $tool || { echo "missing audio tool: $tool"; exit 1; }; \
    done && \
    test -x /opt/crashsdk/irix/usr/sbin/midicomp && \
    ffmpeg -hide_banner -muxers | grep -qw aiff && \
    ffmpeg -hide_banner -encoders | grep -qw pcm_s16be && \
    ffmpeg -hide_banner -decoders | grep -qw vorbis && \
    ffmpeg -hide_banner -decoders | grep -qw flac && \
    ffmpeg -hide_banner -demuxers | grep -qw ogg && \
    ffmpeg -hide_banner -encoders | grep -qw libvorbis && \
    ffmpeg -hide_banner -muxers | grep -qw ogg && \
    ffmpeg -hide_banner -filters | grep -qw aevalsrc