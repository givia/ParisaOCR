#!/bin/sh
# Publish the page on GitHub Pages: web/ with its models, as the only commit of the branch gh-pages
# (90 MB of models and runtimes would otherwise add up in the history). Run build.py first if a model changed.
#
#     web/tools/deploy.sh [OUT]      with OUT: only put the site there, push nothing
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
out=${1:-$(mktemp -d)}
mkdir -p "$out"
cd "$root/web"
for f in models/recognizer.json models/roles.json models/roles.bin models/parisaocr-fa-0.2.onnx \
         models/parisaocr-fa-0.2.gpu.onnx models/ppocrv6-det-small.onnx; do
  [ -s "$f" ] || { echo "$f is missing: run web/tools/build.py" >&2; exit 1; }
done
cp -r index.html app.css coi.js icon.svg card.png js fonts vendor models "$root/LICENSE" "$root/NOTICE" "$out"
find "$out" -name '*.md' ! -name 'LICENSE*' -delete
touch "$out/.nojekyll"
[ $# -eq 0 ] || exit 0
remote=$(git -C "$root" remote get-url origin)
name=$(git -C "$root" log -1 --format=%an) mail=$(git -C "$root" log -1 --format=%ae)
version=$(git -C "$root" describe --always --dirty --exclude '*')
cd "$out"
git init -q -b gh-pages
git add -A
git -c user.name="$name" -c user.email="$mail" commit -q -m "Web page from $version" ${TRAILER:+-m "$TRAILER"}
git push -q --force "$remote" gh-pages
echo "pushed gh-pages from $version"
rm -rf "$out"
