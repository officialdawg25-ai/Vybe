# build.sh <tone> <fmt> <posterSeconds> — render 600 frames, bake poster as frame 0, encode with the tone's music.
set -e
tone=$1; fmt=$2; pt=$3; cd "$(dirname "$0")"; OUT=..
suf=$([ "$fmt" = vertical ] && echo "-vertical" || echo "")
fr=frames-$tone-$fmt
node render.mjs $tone $fmt $fr all
pi=$(python3 -c "print(f'{round($pt*30):04d}')")
cp $fr/f$pi.png poster-$tone-$fmt.png
ffmpeg -loglevel error -y -i poster-$tone-$fmt.png -q:v 2 $OUT/brag-$tone$suf.jpg
mkdir -p $fr-final && cp $fr/f*.png $fr-final/ && cp poster-$tone-$fmt.png $fr-final/f0000.png
ffmpeg -loglevel error -y -framerate 30 -i $fr-final/f%04d.png -i music-$tone.wav -af "loudnorm=I=-14:TP=-1.5:LRA=11" \
  -c:v libx264 -preset slow -crf 17 -pix_fmt yuv420p -r 30 -c:a aac -b:a 192k -ar 48000 -movflags +faststart -t 20 $OUT/brag-$tone$suf.mp4
echo "built $tone $fmt"
