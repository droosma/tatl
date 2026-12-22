# Publishes tatl-voice-trial as one self-contained file for Alpine (musl). See "Voice trial" in deploy/proxmox/README.md.
# The org.k2fsa.sherpa.onnx NuGet package ships glibc libraries only, and those do not run on musl. So this builds the
# C API of the same sherpa-onnx version from source against Alpine's onnxruntime package, and publishes with that library.
# Keep SHERPA_VERSION and SHERPA_COMMIT equal to the package version in Tatl.VoiceTrial.csproj.

FROM alpine:3.23 AS sherpa
ARG SHERPA_VERSION=2.0.4
ARG SHERPA_COMMIT=4d40f91e0ddedf4bc7937aee5a2ca5862785a745
RUN apk add -q build-base cmake git curl linux-headers python3 bash onnxruntime-dev
RUN git clone -q --depth 1 --branch "v$SHERPA_VERSION" https://github.com/k2-fsa/sherpa-onnx.git /src \
    && test "$(git -C /src rev-parse HEAD)" = "$SHERPA_COMMIT"
# -include cstdint: a dependency misses the include with GCC 15. -U_FORTIFY_SOURCE: Alpine's fortify headers break the LTO link.
RUN SHERPA_ONNXRUNTIME_INCLUDE_DIR=/usr/include/onnxruntime SHERPA_ONNXRUNTIME_LIB_DIR=/usr/lib \
    cmake -S /src -B /build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON \
      -DCMAKE_C_FLAGS=-U_FORTIFY_SOURCE -DCMAKE_CXX_FLAGS="-include cstdint -U_FORTIFY_SOURCE" \
      -DSHERPA_ONNX_ENABLE_C_API=ON -DSHERPA_ONNX_ENABLE_BINARY=OFF -DSHERPA_ONNX_ENABLE_PYTHON=OFF \
      -DSHERPA_ONNX_ENABLE_TESTS=OFF -DSHERPA_ONNX_ENABLE_PORTAUDIO=OFF -DSHERPA_ONNX_ENABLE_WEBSOCKET=OFF \
      -DSHERPA_ONNX_ENABLE_TTS=OFF -DSHERPA_ONNX_ENABLE_SPEAKER_DIARIZATION=OFF \
    && cmake --build /build --target sherpa-onnx-c-api -j "$(nproc)"

FROM mcr.microsoft.com/dotnet/sdk:10.0-alpine3.23 AS publish
ARG TARGETARCH
COPY --from=sherpa /build/lib/libsherpa-onnx-c-api.so /native/
WORKDIR /repo
# Without global.json: the SDK image can be a patch behind the version that the file pins.
COPY Directory.Build.props ./
COPY src src
COPY tools tools
RUN rm -rf src/*/bin src/*/obj tools/*/bin tools/*/obj \
    && dotnet publish tools/Tatl.VoiceTrial -c Release \
      -r "linux-musl-$([ "$TARGETARCH" = amd64 ] && echo x64 || echo "$TARGETARCH")" --self-contained \
      -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none \
      -p:SherpaCApi=/native/libsherpa-onnx-c-api.so -o /out \
    && ls -l /out

FROM scratch
COPY --from=publish /out/tatl-voice-trial /
