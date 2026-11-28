#!/bin/bash
set -euo pipefail
umask 077

name='R3 Code Local Signing'
keychain="$HOME/Library/Keychains/login.keychain-db"
identities=$(/usr/bin/security find-identity -v -p codesigning "$keychain")
if [[ "$identities" == *"\"$name\""* ]]; then
  printf 'Signing identity already exists.\n'
  exit 0
fi
if /usr/bin/security find-certificate -c "$name" "$keychain" >/dev/null 2>&1; then
  printf 'The login keychain already has this certificate. Check its trust and private key in Keychain Access.\n' >&2
  exit 1
fi

tmp=$(/usr/bin/mktemp -d)
trap '/bin/rm -rf "$tmp"' EXIT
cat >"$tmp/openssl.conf" <<'CONF'
[req]
distinguished_name = dn
prompt = no
x509_extensions = extensions

[dn]
CN = R3 Code Local Signing

[extensions]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
CONF

/usr/bin/openssl req -new -x509 -newkey rsa:3072 -nodes -days 3650 \
  -config "$tmp/openssl.conf" -keyout "$tmp/key.pem" -out "$tmp/cert.pem"
R3_SIGNING_P12_PASSWORD=$(/usr/bin/openssl rand -hex 24)
export R3_SIGNING_P12_PASSWORD
/usr/bin/openssl pkcs12 -export -in "$tmp/cert.pem" -inkey "$tmp/key.pem" \
  -name "$name" -passout env:R3_SIGNING_P12_PASSWORD -out "$tmp/identity.p12"
/usr/bin/security import "$tmp/identity.p12" -k "$keychain" -f pkcs12 \
  -P "$R3_SIGNING_P12_PASSWORD" -T /usr/bin/codesign
/usr/bin/security add-trusted-cert -r trustRoot -p codeSign -k "$keychain" "$tmp/cert.pem"
/usr/bin/security find-identity -v -p codesigning "$keychain" | /usr/bin/grep -F "\"$name\""
printf 'Set R3_CODESIGN_IDENTITY="%s" when building or running the updater.\n' "$name"
