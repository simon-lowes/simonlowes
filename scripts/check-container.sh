#!/usr/bin/env bash
# Checks how a running copy of the site answers. Usage: check-container.sh http://localhost:8080
set -euo pipefail
base=${1:?address of the running site}
failed=0

# expect <status> <content type starts with> <path> [text the body must hold]
expect() {
  local body status type
  body=$(mktemp)
  read -r status type < <(curl -s -o "$body" -w '%{http_code} %{content_type}\n' "$base$3")
  if [[ $status != "$1" || $type != "$2"* ]] || { [[ -n ${4-} ]] && ! grep -qF "$4" "$body"; }; then
    echo "FAIL $3: got $status $type, wanted $1 $2 ${4-}"
    failed=1
  else
    echo "ok   $3: $status $type"
  fi
  rm -f "$body"
}

for _ in $(seq 30); do
  curl -sf -o /dev/null "$base/" && break
  sleep 1
done

expect 200 text/html / 'Simon Lowes'
expect 200 text/html /blog/ 'Updates, notes'
expect 200 text/plain /llms.txt
expect 200 text/plain /robots.txt
expect 200 text/xml /sitemap-index.xml
expect 200 font/woff2 /fonts/source-sans-3/SourceSans3-Roman-latin.woff2
expect 200 image/webp /sky/still.webp

# Every script and stylesheet the homepage asks for
while read -r path; do
  case $path in
    *.js) expect 200 application/javascript "$path" ;;
    *) expect 200 text/css "$path" ;;
  esac
done < <(curl -s "$base/" | grep -oE '"/(_astro|css)/[^"]+\.(js|css)[^"]*"' | tr -d '"' | sort -u)

# Wrong addresses: the designed page, and never a 200
expect 404 text/html /no-such-page 'Signal Lost'
expect 404 text/html /blog/no-such-post/ 'Signal Lost'
expect 404 text/html /_astro/old.js 'Signal Lost'
expect 404 text/html /404.html 'Signal Lost'
expect 404 text/html /_headers 'Signal Lost'

location=$(curl -s -o /dev/null -D - "$base/blog" | tr -d '\r' | awk 'tolower($1) == "location:" { print $2 }')
if [[ $location != /blog/ ]]; then
  echo "FAIL /blog: redirects to '$location', wanted /blog/"
  failed=1
fi

exit $failed
