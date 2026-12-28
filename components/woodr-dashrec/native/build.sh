#!/bin/sh
# Builds bin/camtap for the head unit (x86-64 Linux, old glibc) on any computer with zig:  sh native/build.sh [zig command]
set -e
cd "$(dirname "$0")/.."
ZIG=${1:-zig}
mkdir -p bin
export MSYS2_ARG_CONV_EXCL='*'      # Git Bash on Windows would rewrite the loader's path
$ZIG cc -target x86_64-linux-gnu.2.17 -O2 -s -Wall -Wextra -Werror native/camtap.c -o bin/camtap -ldl -lpthread -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2
