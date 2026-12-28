/* SPDX-License-Identifier: GPL-3.0-or-later - a stand-in for the car's library: the packets of $FAKE_BUS, for tests on Linux */
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
struct packet { uint32_t size; void *data; };
typedef void (*cb_t)(void *, const struct packet *, void *);
static cb_t cb;
static void *run(void *h)
{
    static uint8_t b[65536]; uint8_t l[4]; FILE *f = fopen(getenv("FAKE_BUS"), "rb"); int n = 0;
    while (f && fread(l, 1, 4, f) == 4) { struct packet p = { l[0] | l[1] << 8 | l[2] << 16, b }; if (fread(b, 1, p.size, f) != p.size) break; cb(h, &p, 0); if (++n % 20 == 0) usleep(1000); }
    return 0;
}
void *ias_avbbridge_create_receiver(const char *a, const char *b) { (void)a; (void)b; return &cb; }
int ias_avbbridge_register_H264_cb(void *h, cb_t c, void *u) { pthread_t t; (void)u; cb = c; return pthread_create(&t, 0, run, h); }
void ias_avbbridge_destroy_receiver(void *h) { (void)h; }
