#!/bin/bash
# Small transparent animations for the overlay tests, made locally with ffmpeg and img2webp.
set -euo pipefail
cd "$1"; mkdir -p frames
disc() { echo "color=c=black:s=${1}:r=10:d=${2},format=rgba,geq=r=255:g=64:b=200:a='255*lt(hypot(X-(${3}+N*${4}),Y-${5}),${6})'"; }
ffmpeg -v error -y -f lavfi -i "$(disc 160x160 2 30 5 80 26)" -plays 0 -f apng anim.apng
ffmpeg -v error -y -f lavfi -i "$(disc 160x160 2 30 5 80 26)" -filter_complex "split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128" -loop 0 anim.gif
ffmpeg -v error -y -f lavfi -i "$(disc 160x160 2 30 5 80 26)" frames/f%03d.png
img2webp -loop 0 -lossless -d 100 frames/f*.png -o anim.webp >/dev/null
ffmpeg -v error -y -f lavfi -i "$(disc 320x180 4 40 6 90 30)" -c:v libvpx-vp9 -pix_fmt yuva420p -auto-alt-ref 0 -b:v 600k alpha-disc.webm
# Large artwork for the "importing never freezes the projector" test, and two that must be refused.
ffmpeg -v error -y -f lavfi -i "testsrc2=s=4096x4096:d=0.1,format=rgba" -frames:v 1 huge.png
ffmpeg -v error -y -f lavfi -i "color=c=red:s=4200x64:d=0.1" -frames:v 1 too-wide.png
ffmpeg -v error -y -f lavfi -i "testsrc2=s=640x360:r=30:d=8,format=rgba" -plays 0 -f apng long-animation.apng
ffmpeg -v error -y -f lavfi -i "testsrc2=s=64x64:r=30:d=22" -loop 0 too-many-frames.gif
ffmpeg -v error -y -f lavfi -i "testsrc2=s=1280x720:r=30:d=20,format=yuva420p" -c:v libvpx -b:v 12M -auto-alt-ref 0 big-overlay.webm
