/* SPDX-License-Identifier: GPL-3.0-or-later
 *
 * camtap - the camera unit's video, as the head unit's media bus carries it, on stdout.
 *
 * Joins one stream of the bus as an extra receiver, beside the car's own, and writes every packet as
 * [4 bytes length, little endian][packet]. It sends nothing to the car and opens no file. It ends when stdout closes.
 *
 * The receiver calls (ias_avbbridge_*) and the idea of joining as one more receiver are from Robert Nisipeanu's
 * waze-on-cluster (GPL-3.0-or-later); the camera's stream number from Side View Dual (zhangwk). The library is the
 * car's own and is opened when this starts, so nothing of BMW's or Intel's is needed to build it.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

struct packet { uint32_t size; void *data; };
typedef void (*packet_cb)(void *handle, const struct packet *p, void *user);

#define RING (8u * 1024 * 1024)
#define MAX_PACKET 65536u
static uint8_t ring[RING];
static size_t head, used;
static unsigned long dropped, seen;
static int done;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t some = PTHREAD_COND_INITIALIZER;

static void put(const void *d, size_t n)
{
    size_t at = (head + used) % RING, a = n < RING - at ? n : RING - at;
    memcpy(ring + at, d, a);
    memcpy(ring, (const uint8_t *)d + a, n - a);
    used += n;
}

/* on the bus's own thread: copy and leave, never wait for the reader */
static void on_packet(void *handle, const struct packet *p, void *user)
{
    (void)handle; (void)user;
    if (!p || !p->data || !p->size || p->size > MAX_PACKET) return;
    const uint8_t len[4] = { (uint8_t)p->size, (uint8_t)(p->size >> 8), (uint8_t)(p->size >> 16), 0 };
    pthread_mutex_lock(&lock);
    seen++;
    if (used + 4 + p->size <= RING) { put(len, 4); put(p->data, p->size); pthread_cond_signal(&some); }
    else dropped++;
    pthread_mutex_unlock(&lock);
}

static void *wait_signal(void *set)
{
    int s;
    sigwait((sigset_t *)set, &s);
    pthread_mutex_lock(&lock); done = 1; pthread_cond_signal(&some); pthread_mutex_unlock(&lock);
    return NULL;
}

int main(int argc, char **argv)
{
    const char *stream = argc > 1 ? argv[1] : "media_transport.avb_streaming.1";
    const char *lib = argc > 2 ? argv[2] : "libias-media_transport-avb_ufipc_bridge.so.1";
    static sigset_t set;
    sigemptyset(&set); sigaddset(&set, SIGTERM); sigaddset(&set, SIGINT);
    pthread_sigmask(SIG_BLOCK, &set, NULL);
    signal(SIGPIPE, SIG_IGN);

    void *so = dlopen(lib, RTLD_NOW);
    if (!so) { fprintf(stderr, "camtap: %s\n", dlerror()); return 3; }
    void *(*create)(const char *, const char *) = (void *(*)(const char *, const char *))dlsym(so, "ias_avbbridge_create_receiver");
    int (*reg)(void *, packet_cb, void *) = (int (*)(void *, packet_cb, void *))dlsym(so, "ias_avbbridge_register_H264_cb");
    void (*destroy)(void *) = (void (*)(void *))dlsym(so, "ias_avbbridge_destroy_receiver");
    if (!create || !reg || !destroy) { fprintf(stderr, "camtap: the car's library has no receiver calls\n"); return 3; }

    char name[64];
    snprintf(name, sizeof name, "woodr.camtap.%d", (int)getpid());
    void *h = create(name, stream);
    if (!h) { fprintf(stderr, "camtap: no receiver on %s\n", stream); return 4; }
    int r = reg(h, on_packet, NULL);
    if (r != 0) { fprintf(stderr, "camtap: register returned %d\n", r); destroy(h); return 4; }
    fprintf(stderr, "camtap: listening on %s\n", stream);

    pthread_t t;
    pthread_create(&t, NULL, wait_signal, &set);
    unsigned long told = 0;
    pthread_mutex_lock(&lock);
    while (!done) {
        if (!used) { pthread_cond_wait(&some, &lock); continue; }
        size_t at = head, n = used < RING - at ? used : RING - at;
        if (n > 262144) n = 262144;
        unsigned long d = dropped;
        pthread_mutex_unlock(&lock);
        if (d != told) { fprintf(stderr, "camtap: %lu packets dropped, the reader is slow\n", d); told = d; }
        ssize_t w = write(1, ring + at, n);          /* these bytes stay put until `used` goes down */
        if (w < 0 && errno != EINTR) { pthread_mutex_lock(&lock); break; }
        pthread_mutex_lock(&lock);
        if (w > 0) { head = (head + (size_t)w) % RING; used -= (size_t)w; }
    }
    done = 1;
    unsigned long s = seen, d = dropped;
    pthread_mutex_unlock(&lock);
    destroy(h);
    fprintf(stderr, "camtap: ended, %lu packets, %lu dropped\n", s, d);
    return 0;
}
