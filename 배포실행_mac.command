#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  NODE_DIR=$(ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -n 1)
  if [ -n "$NODE_DIR" ]; then
    export PATH="$HOME/.nvm/versions/node/$NODE_DIR/bin:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ Node.js가 설치되어 있지 않습니다."
  echo "👉 https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행해 주세요."
  read -r -p "엔터를 누르면 닫힙니다..."
  exit 1
fi

node setup-and-deploy.mjs
echo ""
read -r -p "창을 닫으려면 엔터를 누르세요..."
