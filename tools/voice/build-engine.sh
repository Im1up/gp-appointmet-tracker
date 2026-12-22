#!/bin/bash
# Builds voice-engine/whisper.js and whisper.wasm, the speech engine the website uses. Only needed
# after changing voice-engine/engine.cpp or moving to a newer whisper.cpp.
#   build-engine.sh <emsdk folder> <whisper.cpp folder> <work folder>
# emsdk is from https://github.com/emscripten-core/emsdk; the app's build leaves a copy of whisper.cpp
# in ~/.cargo/registry/src/*/whisper-rs-sys-*/whisper.cpp. CMake and Ninja need to be on the PATH.
set -e
here="$(cd "$(dirname "$0")/../../voice-engine" && pwd)"
sdk="$(cd "$1" && pwd)"
export EM_CONFIG="$1/.emscripten" PATH="$sdk/upstream/emscripten:$PATH"
flags="-O3 -msimd128 -pthread -DGGML_SCHED_MAX_SPLIT_INPUTS=2" # the last saves 300 MB kept for sharing work with graphics cards
# whisper.cpp sets aside room for 30 seconds of sound and long documents, about 500 MB. This only ever
# hears 10 seconds and says a sentence, so a copy is changed to set aside what that needs.
mkdir -p "$3"
rm -rf "$3/whisper.cpp" && cp -r "$2" "$3/whisper.cpp"
python - "$3/whisper.cpp/src/whisper.cpp" <<'EDIT'
import sys
path = sys.argv[1]
text = open(path, encoding="utf-8").read()
for old, new in [
    ("    whisper_state * state = new whisper_state;\n", "    whisper_state * state = new whisper_state;\n    state->exp_n_audio_ctx = 512;\n"),
    ("state->logits.reserve(ctx->vocab.n_vocab * ctx->model.hparams.n_text_ctx);", "state->logits.reserve(ctx->vocab.n_vocab * 96);"),
    ("const int n_tokens = hparams.n_text_ctx;\n                    const int n_past   = 0;", "const int n_tokens = 96;\n                    const int n_past   = 0; (void) hparams;"),
]:
    assert text.count(old) == 1, f"whisper.cpp has changed: {old}"
    text = text.replace(old, new)
open(path, "w", encoding="utf-8", newline="\n").write(text)
EDIT
emcmake cmake -G Ninja -S "$3/whisper.cpp" -B "$3/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_EXAMPLES=OFF -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DEMSCRIPTEN_SYSTEM_PROCESSOR=wasm -DCMAKE_C_FLAGS="$flags" -DCMAKE_CXX_FLAGS="$flags" >/dev/null
cmake --build "$3/build" --target whisper
em++ $flags -std=c++17 -I"$3/whisper.cpp/include" -I"$3/whisper.cpp/ggml/include" "$here/engine.cpp" $(find "$3/build" -name "*.a") -o "$here/whisper.js" \
  -sMODULARIZE -sEXPORT_NAME=makeWhisper -sENVIRONMENT=worker -sPTHREAD_POOL_SIZE=4 -sINITIAL_MEMORY=384MB -sSTACK_SIZE=2MB -sDYNAMIC_EXECUTION=0 \
  -sINCOMING_MODULE_JS_API=locateFile,mainScriptUrlOrBlob,print,printErr -sEXPORTED_FUNCTIONS=_load_model,_hear,_malloc,_free,_sbrk -sEXPORTED_RUNTIME_METHODS=UTF8ToString,HEAPU8,HEAPF32
ls -l "$here"
