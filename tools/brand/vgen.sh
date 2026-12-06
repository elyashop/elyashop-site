set -e
P=$1; OUT=$2
seq=(intro hero features main outro)
dur=(2.2 3.2 3.6 2.8 2.8)
X=0.5; in=""; f=""
for i in "${!seq[@]}"; do
  d=${dur[$i]}; n=$(python3 -c "print(int($d*30))")
  in="$in -i gen/${P}__${seq[$i]}.png"
  f="$f[$i:v]scale=2160:-1,zoompan=z='min(1+0.0009*on,1.06)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=$n:s=1080x1080:fps=30,format=yuv420p,setsar=1[v$i];"
done
prev=v0; off=0
for i in $(seq 1 $((${#seq[@]}-1))); do
  off=$(python3 -c "print(round($off+${dur[$((i-1))]}-$X,3))")
  f="$f[$prev][v$i]xfade=transition=fade:duration=$X:offset=$off[x$i];"; prev=x$i
done
ffmpeg -loglevel error -y $in -filter_complex "${f%;}" -map "[$prev]" -c:v libx264 -preset veryfast -crf 24 -pix_fmt yuv420p -movflags +faststart $OUT
