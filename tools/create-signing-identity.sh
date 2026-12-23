#!/bin/zsh
# Creates the self-signed code signing identity tools/package.sh signs with.
# Run once per build machine. Keep it: a new certificate makes macOS treat the
# app as a different program and forget the permissions granted to it.
set -euo pipefail
name="Firehogs Local Signing"
if security find-identity -p codesigning | grep -q "\"$name\""; then
  echo "$name already exists"
  exit 0
fi
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cat > "$dir/cert.cnf" <<CNF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $name
[ext]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CNF
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -config "$dir/cert.cnf" \
  -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
openssl pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" -name "$name" \
  -out "$dir/id.p12" -passout pass:firehogs
security import "$dir/id.p12" -k ~/Library/Keychains/login.keychain-db -P firehogs -T /usr/bin/codesign
echo "Created $name"
