#!/usr/bin/env bash
# Downloads the library that the tests of generated Java code need: download-jackson.sh <folder>
set -euo pipefail
mkdir -p "$1"
cd "$1"

# Maven Central refuses machines whose address has asked too often, which happens on shared ones. Google
# keeps an official copy. The checksums make sure that both deliver the same files.
sources=(
  "${MAVEN_CENTRAL:-https://repo1.maven.org/maven2}"
  https://maven-central.storage-download.googleapis.com/maven2
)
version=2.18.2
for name in annotations core databind; do
  file=jackson-$name-$version.jar
  for source in "${sources[@]}"; do
    curl --fail --silent --show-error --location --retry 2 --retry-all-errors --retry-max-time 20 \
      --max-time 60 --output "$file" "$source/com/fasterxml/jackson/core/jackson-$name/$version/$file" && break
  done
done
sha256sum --check <<'SUMS'
581bd61000ef7648943f781ca05689e56d03f6052748365a8e2b3a9b5d3fa32f  jackson-annotations-2.18.2.jar
d8054ae7c0d1c2d2f55d28e46026ebe5892881f3fab5f439233184381c3b4a1f  jackson-core-2.18.2.jar
4b364e6850dc89172fcf1d4dd26b8ff5488eda44ff4657e22dd265203dd5ab3c  jackson-databind-2.18.2.jar
SUMS
