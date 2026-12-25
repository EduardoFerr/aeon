#!/bin/bash
# Gera o pacote (.aab) assinado para enviar ao Google Play.
# A chave de envio fica FORA do repositorio. Na primeira vez o keytool a cria e pede a senha que voce escolher.
set -euo pipefail
cd "$(dirname "$0")/.."
CHAVE="${AEON_KEYSTORE:-$HOME/.aeonfool/upload.keystore}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"

if [ ! -f "$CHAVE" ]; then
    mkdir -p "$(dirname "$CHAVE")" && chmod 700 "$(dirname "$CHAVE")"
    echo "Criando a chave de envio em $CHAVE. Guarde o arquivo e a senha."
    keytool -genkeypair -keystore "$CHAVE" -alias aeonfool -keyalg RSA -keysize 2048 -validity 10000
fi

(cd android && ./gradlew --console=plain -q clean bundleRelease)
mkdir -p play/saida
cp android/app/build/outputs/bundle/release/app-release.aab play/saida/aeonfool.aab
echo "Assinando o pacote:"
jarsigner -keystore "$CHAVE" -sigalg SHA256withRSA -digestalg SHA-256 play/saida/aeonfool.aab aeonfool
echo
echo "Impressao digital da chave de envio (use em play/assetlinks.sh):"
keytool -list -v -keystore "$CHAVE" -alias aeonfool | grep "SHA256:"
echo "Pacote pronto: play/saida/aeonfool.aab"
