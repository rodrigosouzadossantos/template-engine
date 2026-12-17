#!/bin/bash

G='\033[0;32m'
B='\033[0;34m'
Y='\033[0;33m'
R='\033[0;31m'
NC='\033[0m'

SCRIPT_DIR=$(dirname "$(realpath "$0")")
FORCE_PYTHON=0

run_python_server() {
    echo -e "${G}[+] Running specialized Python memory-cached server...${NC}"
    python3 "${SCRIPT_DIR}/server.py"
}

while getopts "p" opt; do
    case ${opt} in
        p ) FORCE_PYTHON=1 ;;
        * ) echo "Usage: $0 [-p]"; exit 1 ;;
    esac
done

HAS_NPM=0
HAS_PY=0
command -v npm &> /dev/null && HAS_NPM=1
command -v python3 &> /dev/null && HAS_PY=1

unset ACTION MSG

{ \
  [ "$FORCE_PYTHON" -eq 1 ] && {
    [ "$HAS_PY" -eq 0 ] && {
      echo -e "${R}[-] Error: Python forced but unavailable.${NC}"
      exit 1
    } || {
      ACTION="run_python_server"
      MSG="${Y}[!] Python forced via option. Launching..."
    }
  }; \
} || { \
  [ "$HAS_NPM" -eq 1 ] && [ -f "${SCRIPT_DIR}/package.json" ] && {
    ACTION="npm --prefix ${SCRIPT_DIR} start"
    MSG="${G}[+] package.json + npm detected. Launching..."
  }; \
} || { \
  [ "$HAS_PY" -eq 1 ] && {
    ACTION="run_python_server"
    MSG="${G}[+] Running standard Python server..."
  }; \
}

if [ -z "$ACTION" ]; then
  echo -e "${R}[-] Error: Missing environment.${NC}"
  exit 1
fi

echo -e "${MSG}${NC}"

$ACTION
