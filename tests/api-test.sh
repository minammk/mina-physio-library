#!/usr/bin/env bash
# Quick curl proof of the payment gate. Run while the server is up: bash tests/api-test.sh
set -u
BASE="${BASE:-http://localhost:3000}"
EMAIL="curl-$(date +%s)@demo.local"

echo "1) register a new member"
TOKEN=$(curl -s -X POST "$BASE/api/auth/register" -H 'Content-Type: application/json' \
  -d "{\"name\":\"عضو كيرل\",\"email\":\"$EMAIL\",\"password\":\"Curl@12345\",\"device\":{\"label\":\"curl\",\"fingerprint\":\"curl-fp\"}}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).token))")
echo "   token: ${TOKEN:0:24}…"

echo "2) locked member asks for the library list"
curl -s -o /dev/null -w "   GET /api/content            -> %{http_code}\n" -H "Authorization: Bearer $TOKEN" "$BASE/api/content"

echo "3) locked member asks for a file URL directly"
curl -s -w "\n   GET /api/content/1/file     -> %{http_code}\n" -H "Authorization: Bearer $TOKEN" "$BASE/api/content/1/file"

echo "4) no token at all"
curl -s -o /dev/null -w "   GET /api/content/1/file     -> %{http_code}\n" "$BASE/api/content/1/file"

echo "5) admin approves, then the same member asks again"
ADMIN=$(curl -s -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"${ADMIN_EMAIL:-admin@mina-physio.local}\",\"password\":\"${ADMIN_PASSWORD:-Admin@12345}\",\"device\":{\"label\":\"curl-admin\",\"fingerprint\":\"curl-admin-fp\"}}" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).token))")
PID=$(curl -s -X POST "$BASE/api/payments" -H "Authorization: Bearer $TOKEN" -F "method_key=instapay" -F "reference=CURL-1" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).payment_id))")
curl -s -o /dev/null -w "   POST approve payment $PID      -> %{http_code}\n" -X POST -H "Authorization: Bearer $ADMIN" "$BASE/api/admin/payments/$PID/approve"
curl -s -o /dev/null -w "   GET /api/content/1/file     -> %{http_code}\n" -H "Authorization: Bearer $TOKEN" "$BASE/api/content/1/file"
