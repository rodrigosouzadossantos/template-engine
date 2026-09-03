#!/bin/bash

G='\033[0;32m'
B='\033[0;34m'
Y='\033[0;33m'
R='\033[0;31m'
NC='\033[0m'

FORCE_PYTHON=0

run_python_server() {
    echo -e "${G}[+] Running specialized Python memory-cached server...${NC}"
    python3 server.py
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

if [ $FORCE_PYTHON -eq 1 ] && [ $HAS_PY -eq 0 ]; then
    echo -e "${R}[-] Error: Python execution forced but 'python3' command is unavailable.${NC}"
    exit 1
fi

SERVER_TYPE="NONE"

if [ $FORCE_PYTHON -eq 1 ]; then
    SERVER_TYPE="PYTHON_FORCED"
elif [ -f "package.json" ] && [ $HAS_NPM -eq 1 ]; then
    SERVER_TYPE="NODE"
elif [ $HAS_PY -eq 1 ]; then
    SERVER_TYPE="PYTHON_FALLBACK"
fi

case "$SERVER_TYPE" in
    "PYTHON_FORCED")
        echo -e "${Y}[!] Python forced via option. Launching...${NC}"
        run_python_server
        ;;
    "NODE")
        echo -e "${G}[+] package.json + npm detected. Launching...${NC}"
        npm start
        ;;
    "PYTHON_FALLBACK")
        echo -e "${G}[+] Running standard Python server...${NC}"
        run_python_server
        ;;
    *)
        echo -e "${R}[-] Error: Missing required tool environment.${NC}"
        exit 1
        ;;
esac
