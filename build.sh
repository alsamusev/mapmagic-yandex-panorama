#!/bin/sh
# Собирает dist/mapmagic-yandex-panorama.zip (расширение Chrome)
# и userscript/mapmagic-yandex-panorama.user.js (для Tampermonkey) из extension/content.js
set -e
cd "$(dirname "$0")"

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' extension/manifest.json)

mkdir -p dist userscript
rm -f dist/mapmagic-yandex-panorama.zip
(cd extension && zip -qr ../dist/mapmagic-yandex-panorama.zip . -x '.*')

cat > userscript/mapmagic-yandex-panorama.user.js <<EOF
// ==UserScript==
// @name         MapMagic + Яндекс Панорамы
// @namespace    mapmagic-yandex-panorama
// @version      $VERSION
// @description  Слой покрытия Яндекс Панорам в меню слоёв MapMagic и Alt/Option+клик — открыть ближайшую панораму
// @match        https://mapmagic.app/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

EOF
cat extension/content.js >> userscript/mapmagic-yandex-panorama.user.js

echo "Собрано: v$VERSION"
echo "  dist/mapmagic-yandex-panorama.zip"
echo "  userscript/mapmagic-yandex-panorama.user.js"
