// C ABI for the Python karaoke separator.
#include "device.hpp"

namespace {
using loggerythm::rdna3::Device;
using loggerythm::rdna3::require;
thread_local std::string err;
template <typename Fun> int checked(Fun f) {
    try {
        return f();
    } catch (const std::exception &e) {
        err = e.what();
        return -1;
    }
}
} // namespace
extern "C" {
const char *lgr_error() {
    return err.c_str();
}
Device *lgr_open() {
    Device *d = nullptr;
    try {
        d = new Device();
        d->init();
        return d;
    } catch (const std::exception &e) {
        err = (d ? d->info : std::string()) + " " + e.what();
        delete d;
        return nullptr;
    }
}
const char *lgr_name(Device *d) {
    return d->info.c_str();
}
void lgr_close(Device *d) {
    delete d;
}
int lgr_buffer(Device *d, size_t n, int kind) {
    return checked([&] { return d->buffer(n, kind); });
}
int lgr_copy(Device *d, unsigned id, void *raw, size_t n, int from_gpu) {
    return checked([&] {
        auto &m = d->mem.at(id);
        require(raw && n && n <= m.bytes, "Invalid copy");
        if (from_gpu) {
            std::memcpy(raw, m.addr, n);
        } else {
            std::memcpy(m.addr, raw, n);
        }
        return 0;
    });
}
int lgr_kernel(Device *d, const uint32_t *s, size_t n) {
    return checked([&] { return d->kernel(s, n); });
}
int lgr_begin(Device *d, int profile) {
    return checked([&] {
        d->begin(profile);
        return 0;
    });
}
int lgr_add(Device *d, int shader, const int *ids, unsigned n, const uint32_t *params, unsigned x, unsigned y,
            unsigned z) {
    return checked([&] { return d->dispatch(shader, ids, n, params, x, y, z); });
}
int lgr_end(Device *d) {
    return checked([&] {
        d->end();
        return 0;
    });
}
int lgr_run(Device *d, double *result, unsigned n) {
    return checked([&] {
        d->run(result, n);
        return 0;
    });
}
}
