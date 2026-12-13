#!/bin/bash
set -e
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

cd "$(dirname "$0")"

echo "=== 1. Iniciando sesión en Firebase ==="
npx --yes firebase-tools login

echo ""
echo "=== 2. Seleccionando o creando proyecto Firebase ==="
npx --yes firebase-tools use --add

echo ""
echo "=== 3. Subiendo web (Hosting) y reglas (Firestore) ==="
npx --yes firebase-tools deploy --only hosting,firestore

echo ""
echo "✅ Listo. Revisa arriba la URL (Hosting URL) para abrirla desde el celular."
