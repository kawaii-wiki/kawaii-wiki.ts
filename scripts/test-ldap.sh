#!/usr/bin/env bash
set -euo pipefail

# Starts an OpenLDAP server with made-up people and a certificate made for this
# run, and signs in against it over LDAPS and StartTLS. Needs Docker and openssl.

repo_root="$(cd "$(dirname "$0")/.." && pwd)"
name="kawaii-wiki-ldap-test-$$"
image="kawaii-wiki-ldap-test"
work="$(mktemp -d)"

cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

echo "== building the OpenLDAP image =="
docker build -q -t "$image" - >/dev/null <<'DOCKERFILE'
FROM alpine:3.22
RUN apk add --no-cache openldap openldap-back-mdb openldap-clients
DOCKERFILE

openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Kawaii Wiki test CA' \
  -keyout "$work/ca.key" -out "$work/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=localhost' \
  -keyout "$work/server.key" -out "$work/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' >"$work/server.ext"
openssl x509 -req -in "$work/server.csr" -CA "$work/ca.pem" -CAkey "$work/ca.key" -CAcreateserial \
  -days 1 -extfile "$work/server.ext" -out "$work/server.pem" 2>/dev/null

password="$(openssl rand -hex 16)"

# An anonymous "bind" with a name and no password is allowed on purpose, so that
# the test shows that the wiki never makes one.
cat >"$work/slapd.conf" <<CONF
include /etc/openldap/schema/core.schema
include /etc/openldap/schema/cosine.schema
include /etc/openldap/schema/inetorgperson.schema
modulepath /usr/lib/openldap
moduleload back_mdb
allow bind_anon_dn
TLSCACertificateFile /test/ca.pem
TLSCertificateFile /test/server.pem
TLSCertificateKeyFile /test/server.key
sizelimit size.soft=500 size.hard=500 size.pr=500 size.prtotal=unlimited
database mdb
suffix dc=example,dc=test
rootdn cn=admin,dc=example,dc=test
rootpw ${password}
directory /var/lib/openldap/test
access to attrs=userPassword
  by anonymous auth
  by * none
access to *
  by users read
  by * none
CONF

{
  printf 'dn: dc=example,dc=test\nobjectClass: dcObject\nobjectClass: organization\ndc: example\no: Test\n\n'
  for unit in people groups services; do
    printf 'dn: ou=%s,dc=example,dc=test\nobjectClass: organizationalUnit\nou: %s\n\n' "$unit" "$unit"
  done
  printf 'dn: cn=wiki,ou=services,dc=example,dc=test\nobjectClass: organizationalRole\nobjectClass: simpleSecurityObject\ncn: wiki\nuserPassword: %s\n\n' "$password"
  # More people than one page of an answer holds.
  for number in $(seq 1 1100); do
    uid="$(printf 'user%04d' "$number")"
    printf 'dn: uid=%s,ou=people,dc=example,dc=test\nobjectClass: inetOrgPerson\nuid: %s\ncn: %s\nsn: Test\ndisplayName: %s\nmail: %s@example.com\nuserPassword: %s\n\n' \
      "$uid" "$uid" "$uid" "$uid" "$uid" "$password"
  done
  printf 'dn: cn=Finance,ou=groups,dc=example,dc=test\nobjectClass: groupOfNames\ncn: Finance\nmember: uid=user0001,ou=people,dc=example,dc=test\n\n'
} >"$work/people.ldif"

# The server in the container runs as another user and has to read these.
chmod 755 "$work"
chmod 644 "$work"/*

echo "== starting slapd =="
docker run -d --name "$name" -p 127.0.0.1::389 -p 127.0.0.1::636 -v "$work:/test:ro" "$image" sh -c '
  set -e
  mkdir -p /var/lib/openldap/test
  slapadd -q -f /test/slapd.conf -l /test/people.ldif
  exec slapd -f /test/slapd.conf -h "ldap:/// ldaps:///" -d 0
' >/dev/null

port() { docker port "$name" "$1/tcp" | head -n1 | sed 's/.*://'; }
for _ in $(seq 1 60); do
  if docker exec "$name" ldapwhoami -x -H ldap://localhost -D cn=admin,dc=example,dc=test -w "$password" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ -z "${ready:-}" ]; then
  docker logs "$name"
  echo "slapd did not start" >&2
  exit 1
fi

echo "== LDAP against OpenLDAP =="
cd "$repo_root"
KAWAII_WIKI_TEST_LDAP_URL="ldaps://localhost:$(port 636)" \
KAWAII_WIKI_TEST_LDAP_STARTTLS_URL="ldap://localhost:$(port 389)" \
KAWAII_WIKI_TEST_LDAP_CA_FILE="$work/ca.pem" \
KAWAII_WIKI_TEST_LDAP_PASSWORD="$password" \
  bun test apps/server/src/http/ldap-server.test.ts
