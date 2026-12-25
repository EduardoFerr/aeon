# Aeon Fool no Google Play

O app Android é uma Trusted Web Activity (TWA): abre aeonfool.com em tela cheia. O que muda no site muda no app, sem publicar versão nova na loja.

- `android/`: projeto Android (pacote `com.aeonfool.app`, Android 7 ou mais novo, alvo API 36). Configuração em `android/twa-manifest.json`.
- `play/loja/`: textos e artes da ficha.
- `play/gerar-pacote.sh`: gera o `.aab` assinado.
- `play/assetlinks.sh`: liga o site ao app.

## Passo a passo

1. Criar a conta de desenvolvedor no [Play Console](https://play.google.com/console) (taxa única de US$ 25 e verificação de identidade).
2. No terminal, `play/gerar-pacote.sh`. Guarde `~/.aeonfool/upload.keystore` e a senha em local seguro.
3. No Play Console, criar o app e enviar `play/saida/aeonfool.aab` em um teste.
4. Copiar a impressão digital SHA-256 em "Integridade do app > Assinatura do app" e rodar `play/assetlinks.sh <SHA do Google> <SHA da chave de envio>`.
5. Publicar o site (merge na `main`) e conferir https://aeonfool.com/.well-known/assetlinks.json.
6. Preencher a ficha (`play/loja/ficha.md`), classificação de conteúdo, anúncios e segurança dos dados.
7. Conta pessoal nova: teste fechado com pelo menos 12 testadores por 14 dias seguidos antes de pedir a produção.

Para uma versão nova do app Android, aumentar `versionCode` em `android/app/build.gradle` e em `android/twa-manifest.json`.
