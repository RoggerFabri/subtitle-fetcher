#!/bin/sh
# Builds a fake media library for trying the web UI without real media.
#   sh dev/demo-library.sh DIR          # 18 movies, 6 series
#   sh dev/demo-library.sh DIR --large  # ~900 movies, ~220 series, for performance checks
# Video files are empty; subtitles are tiny .srt files next to some of them.
# About a third of the folders get a poster.jpg (and the same folders a
# fanart.jpg), so the posters and banners views show real art next to
# fallback tiles.
set -eu

DIR=${1:?usage: demo-library.sh DIR [--large]}
LARGE=${2:-}

rm -rf "$DIR"
mkdir -p "$DIR/Movies" "$DIR/Series"

# 1x1 JPEG, used as poster/fanart so the art viewer has something to show.
JPEG_B64='/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
decode() { printf '%s' "$JPEG_B64" | base64 -d 2>/dev/null || printf '%s' "$JPEG_B64" | base64 -D; }

srt() {
  cat > "$1" <<'EOF'
1
00:00:01,000 --> 00:00:03,500
This is a demo subtitle.

2
00:00:04,000 --> 00:00:06,000
Nothing to see here.
EOF
}

# movie NAME YEAR SUB(0|1) NFO(0|1) POSTER(0|1)
movie() {
  d="$DIR/Movies/$1 ($2)"
  mkdir -p "$d"
  : > "$d/$1 ($2) 1080p.mkv"
  [ "$3" = 1 ] && srt "$d/$1 ($2) 1080p.srt"
  if [ "$4" = 1 ]; then
    cat > "$d/movie.nfo" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<movie>
  <title>$1</title>
  <year>$2</year>
  <plot>A demo film made of empty files, here so the details view has something to show.</plot>
  <tagline>Every frame needs a caption.</tagline>
  <runtime>104</runtime>
  <rating>7.4</rating>
  <genre>Drama</genre>
  <genre>Mystery</genre>
  <director>Ada Example</director>
  <studio>Demo Pictures</studio>
  <uniqueid type="imdb" default="true">tt0111161</uniqueid>
  <actor><name>Sam Placeholder</name><role>Lead</role></actor>
  <actor><name>Rae Fixture</name><role>Friend</role></actor>
</movie>
EOF
    decode > "$d/fanart.jpg"
  fi
  if [ "$5" = 1 ]; then
    decode > "$d/poster.jpg"
    decode > "$d/fanart.jpg"
  fi
  return 0
}

# series NAME SEASONS EPISODES SUBBED_PER_SEASON POSTER(0|1)
series() {
  s=1
  while [ "$s" -le "$2" ]; do
    d="$DIR/Series/$1/Season $s"
    mkdir -p "$d"
    e=1
    while [ "$e" -le "$3" ]; do
      code=$(printf 'S%02dE%02d' "$s" "$e")
      : > "$d/$1 - $code.mkv"
      [ "$e" -le "$4" ] && srt "$d/$1 - $code.srt"
      e=$((e + 1))
    done
    s=$((s + 1))
  done
  if [ "$5" = 1 ]; then
    decode > "$DIR/Series/$1/poster.jpg"
    decode > "$DIR/Series/$1/fanart.jpg"
  fi
  return 0
}

movie "The Quiet Harbour" 2019 1 1 1
movie "Paper Lanterns" 2021 0 1 0
movie "Northbound" 2016 0 0 1
movie "A Year Without Rain" 2022 1 0 0
movie "Glass Orchard" 2018 0 0 1
movie "Tom & Jerry's \"Big\" <Day>" 2020 0 0 0
movie "Peçanha Contra o Animal" 2021 0 0 0
movie "Under the Lighthouse" 2015 1 0 0
movie "Static" 2023 0 0 0
movie "The Long Corridor" 2012 1 1 1
movie "Small Hours" 2017 0 0 0
movie "Seven Bridges" 2010 1 0 0
movie "Moth Season" 2024 0 0 1
movie "The Cartographer" 2014 1 0 0
movie "Kaleidoscope Road" 2019 0 0 0
movie "Ember & Ash" 2020 1 0 1
movie "Low Tide" 2013 0 0 0
movie "Winter Logic" 2022 1 0 0

series "Harbour Lights" 3 8 8 1
series "The Night Shift Bakery" 2 10 4 0
series "Small Planet" 2 6 0 1
series "Cold Case Garden" 3 10 7 0
series "Pip and the Paper Boats" 2 26 26 0
series "Atlas of Weather" 1 8 2 0

if [ "$LARGE" = "--large" ]; then
  i=1
  while [ "$i" -le 900 ]; do
    movie "Synthetic Feature $i" $((1960 + i % 64)) $((i % 3 == 0 ? 0 : 1)) 0 $((i % 3 == 1 ? 1 : 0))
    i=$((i + 1))
  done
  i=1
  while [ "$i" -le 220 ]; do
    series "Synthetic Show $i" $((1 + i % 4)) $((6 + i % 7)) $((i % 5 * 2)) $((i % 3 == 2 ? 1 : 0))
    i=$((i + 1))
  done
fi

echo "Demo library ready at $DIR"
