// The speech engine for browsers: whisper.cpp with just the two things voice-worker.js needs. The
// settings match src-tauri/src/ears.rs, so the website and the Windows app hear the same way.
// tools/voice/build-engine.sh turns it into whisper.js and whisper.wasm.
#include "whisper.h"
#include <cstdlib>
#include <string>

static whisper_context *model = nullptr;
static whisper_state *state = nullptr;
static std::string words;
static const char *HINT = "At the surgery we count EA, SDA, resp hub, routine and on the day appointments. How many EAs, SDAs? Take off, add, minus, set to.";

extern "C" {
int load_model(void *bytes, size_t size) {
    whisper_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    whisper_context_params how = whisper_context_default_params();
    how.use_gpu = false;
    how.flash_attn = false;
    if (model) whisper_free(model);
    model = whisper_init_from_buffer_with_params_no_state(bytes, size, how);
    free(bytes); // it's been copied, and the rest needs the room
    if (!model) return 0;
    state = whisper_init_state(model);
    return state != nullptr;
}

const char *hear(const float *sound, int count, int threads) {
    words.clear();
    if (!state) return words.c_str();
    whisper_full_params how = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
    how.greedy.best_of = 1;
    how.n_threads = threads;
    how.language = "en";
    how.initial_prompt = HINT;
    how.audio_ctx = 512; // look at 10 seconds rather than its usual 30, which is much quicker
    how.no_timestamps = true;
    how.single_segment = true;
    how.no_context = true;
    how.temperature_inc = 0.0f;
    how.suppress_nst = true;
    how.max_tokens = 48;
    how.print_progress = how.print_realtime = how.print_timestamps = how.print_special = false;
    if (whisper_full_with_state(model, state, how, sound, count) != 0) return words.c_str();
    for (int i = 0; i < whisper_full_n_segments_from_state(state); i++) words += whisper_full_get_segment_text_from_state(state, i);
    return words.c_str();
}
}
