# tile.sh <dir> <out.png> <cols> <width> — tiles all PNGs in dir (black fill for the last row)
d=$1; out=$2; c=$3; w=$4; files=($(ls $d/*.png)); n=${#files[@]}
W0=$(ffprobe -v error -show_entries stream=width -of csv=p=0 ${files[0]}); H0=$(ffprobe -v error -show_entries stream=height -of csv=p=0 ${files[0]})
h=$(( (w*H0/W0)/2*2 ))
in=""; f=""; for i in $(seq 0 $((n-1))); do in="$in -i ${files[$i]}"; f="$f[$i]scale=$w:$h[v$i];"; done
rows=""; r=0; for s in $(seq 0 $c $((n-1))); do row=""; k=0; for i in $(seq $s $((s+c-1))); do [ $i -lt $n ] && row="$row[v$i]" && k=$((k+1)); done
  if [ $k -lt $c ]; then for z in $(seq $k $((c-1))); do f="${f}color=black:s=${w}x${h}:d=1[pad$r$z];"; row="$row[pad$r$z]"; done; fi
  f="$f${row}hstack=$c[r$r];"; rows="$rows[r$r]"; r=$((r+1)); done
if [ $r -gt 1 ]; then ffmpeg -loglevel error -y $in -filter_complex "${f}${rows}vstack=$r" -frames:v 1 $out; else ffmpeg -loglevel error -y $in -filter_complex "${f%;}" -map "[r0]" -frames:v 1 $out 2>/dev/null || ffmpeg -loglevel error -y $in -filter_complex "${f}[r0]null" -frames:v 1 $out; fi
