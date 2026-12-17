#!/usr/bin/env bash
set -euo pipefail

TOOLS_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "${TOOLS_DIR}/.." && pwd)
cd "${ROOT_DIR}"

subject=""
body=""
all=0
run_chk=0
files=()
after_sep=0

while [ "$#" -gt 0 ]; do
  if [ "${after_sep}" -eq 1 ]; then
    files+=("$1")
    shift
    continue
  fi
  case "$1" in
    --)
      after_sep=1
      shift
      ;;
    --all)
      all=1
      shift
      ;;
    --check)
      run_chk=1
      shift
      ;;
    -m)
      [ "$#" -ge 2 ] || { echo "Missing -m value" >&2; exit 2; }
      subject=$2
      shift 2
      ;;
    --message=*)
      subject=${1#--message=}
      shift
      ;;
    -b)
      [ "$#" -ge 2 ] || { echo "Missing -b value" >&2; exit 2; }
      body=$2
      shift 2
      ;;
    --body=*)
      body=${1#--body=}
      shift
      ;;
    *)
      files+=("$1")
      shift
      ;;
  esac
done

if [ -z "${subject}" ] || {
  [ "${all}" -eq 0 ] && [ "${#files[@]}" -eq 0 ]
}; then
  printf "Usage: bash tools/commit.sh [--check] " >&2
  printf "-m <subject> [-b <body>] (--all | -- <files...>)\n" >&2
  exit 2
fi

if [ "${run_chk}" -eq 1 ]; then
  bash "${TOOLS_DIR}/check.sh" --fast
fi

if [ "${all}" -eq 1 ]; then
  add_cmd=(git add -A)
else
  add_cmd=(git add -- "${files[@]}")
fi

if ! add_out=$("${add_cmd[@]}" 2>&1); then
  printf "FAIL git add\n%s\n" "${add_out}" >&2
  exit 1
fi

commit_cmd=(git commit -S -m "${subject}")
if [ -n "${body}" ]; then
  commit_cmd+=(-m "${body}")
fi

if ! commit_out=$("${commit_cmd[@]}" 2>&1); then
  printf "FAIL git commit\n%s\n" "${commit_out}" >&2
  exit 1
fi

hash=$(git rev-parse --short HEAD)
stat=$(
  git diff-tree --root --no-commit-id --shortstat -r HEAD |
    sed 's/^ *//'
)
raw=$(git cat-file -p HEAD)

if printf "%s\n" "${raw}" |
  grep -qE '^gpgsig -----BEGIN (SSH|PGP) SIGNATURE-----'; then
  signed="yes"
else
  signed="no"
fi

dirty=$(git status --porcelain | sed '/^$/d' | wc -l)
if [ "${dirty}" -eq 0 ]; then
  tree="clean"
else
  tree="${dirty} dirty"
fi

printf "COMMIT: %s %s\n" "${hash}" "${subject}"
printf "VERIFY: %s | signed: %s | tree: %s\n" \
  "${stat:-no diff}" "${signed}" "${tree}"

if [ "${signed}" != "yes" ]; then
  exit 1
fi
