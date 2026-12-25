#!/bin/bash
# Escreve public/.well-known/assetlinks.json, que liga aeonfool.com ao app Android (sem ele o app abre com barra de endereco).
# Uso: play/assetlinks.sh <SHA256 da chave do Google Play> [<SHA256 da chave de envio>]
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -ge 1 ] || { sed -n '2,3p' "$0"; exit 1; }
node -e '
const fs = require("fs");
const digitais = process.argv.slice(1).map((d) => d.trim().toUpperCase());
for (const d of digitais) if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(d)) { console.error("Impressao digital invalida: " + d); process.exit(1); }
fs.mkdirSync("public/.well-known", { recursive: true });
fs.writeFileSync("public/.well-known/assetlinks.json", JSON.stringify([{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: "com.aeonfool.app", sha256_cert_fingerprints: digitais },
}], null, 2) + "\n");
console.log("Escrito public/.well-known/assetlinks.json");
' -- "$@"
