#!/usr/bin/env bash
set -euo pipefail

TOOLS_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT_DIR=$(cd "${TOOLS_DIR}/.." && pwd)
cd "${ROOT_DIR}"

fmt_time() {
  local ms=$1
  if [ "${ms}" -ge 1000 ]; then
    awk -v m="${ms}" 'BEGIN { printf "%.2fs", m / 1000 }'
  else
    printf "%dms" "${ms}"
  fi
}

now_ms() {
  date +%s%3N
}

run_check() {
  local name=$1
  local summary=$2
  shift 2
  local t0 t1 ms out rc
  t0=$(now_ms)
  if out=$("$@" 2>&1); then
    rc=0
  else
    rc=$?
  fi
  t1=$(now_ms)
  ms=$((t1 - t0))

  if [ "${rc}" -eq 0 ]; then
    printf "PASS %s (%s) [%s]\n" \
      "${name}" "${summary}" "$(fmt_time "${ms}")"
    return 0
  fi

  printf "FAIL %s [%s]\n" "${name}" "$(fmt_time "${ms}")"
  if [ -n "${out}" ]; then
    printf "%s\n" "${out}"
  fi
  return 1
}

check_lint() {
  local t0 t1 ms out rc detail
  t0=$(now_ms)
  if out=$(
    biome lint --error-on-warnings \
      src/ tests/ 2>&1
  ); then
    rc=0
  else
    rc=$?
  fi
  t1=$(now_ms)
  ms=$((t1 - t0))

  if [ "${rc}" -eq 0 ]; then
    detail=$(
      printf "%s\n" "${out}" |
        grep -oE 'Checked [0-9]+ files?' |
        tr '[:upper:]' '[:lower:]' || true
    )
    printf "PASS lint (%s) [%s]\n" \
      "${detail:-0 errors}" "$(fmt_time "${ms}")"
    return 0
  fi

  printf "FAIL lint [%s]\n" "$(fmt_time "${ms}")"
  printf "%s\n" "${out}"
  return 1
}

check_fmt() {
  run_check "fmt" "src/template-engine.js" \
    biome format src/template-engine.js
}

check_cols() {
  local t0 t1 ms bad count
  t0=$(now_ms)
  bad=$(
    awk '
      length($0) > 69 {
        printf "%s:%d (%d cols)\n", FILENAME, FNR, length($0)
      }
    ' src/template-engine.js \
      tests/template-engine.test.mjs \
      tools/check.sh tools/commit.sh | sed '/^$/d'
  )
  t1=$(now_ms)
  ms=$((t1 - t0))

  if [ -z "${bad}" ]; then
    printf "PASS cols (0 lines > 69) [%s]\n" \
      "$(fmt_time "${ms}")"
    return 0
  fi

  count=$(printf "%s\n" "${bad}" | wc -l)
  printf "FAIL cols (%d lines > 69) [%s]\n" \
    "${count}" "$(fmt_time "${ms}")"
  printf "%s\n" "${bad}"
  return 1
}

check_emoji() {
  local py_code
  py_code="import glob,sys
paths=glob.glob('docs/adr/*.md')+[
  'src/template-engine.js','src/template-engine.css',
  'tests/template-engine.test.mjs','tools/check.sh',
  'tools/commit.sh','README.md']
bad=[]
for p in paths:
  t=open(p,encoding='utf-8').read()
  for ch in t:
    o=ord(ch)
    if (0x1F300<=o<=0x1FAFF or 0x2600<=o<=0x27BF
        or o in (0xFE0F,0x200D)):
      bad.append(f'{p}: U+{o:04X}')
if bad:
  print('\\n'.join(bad))
  sys.exit(1)"
  run_check "emoji" "0 emojis" python3 -B -c "${py_code}"
}

check_sh() {
  run_check "sh" "3 scripts" \
    bash -n tools/check.sh tools/commit.sh tools/start.sh
}

check_py() {
  run_check "py" "tools/server.py" \
    python3 -B -c \
    "import ast; ast.parse(open('tools/server.py').read())"
}

check_test() {
  local t0 t1 ms out rc total pass fail fail_blk
  t0=$(now_ms)
  if out=$(node --test tests/template-engine.test.mjs 2>&1); then
    rc=0
  else
    rc=$?
  fi
  t1=$(now_ms)
  ms=$((t1 - t0))

  total=$(
    printf "%s\n" "${out}" |
      awk '/ℹ tests / { print $3; exit }'
  )
  pass=$(
    printf "%s\n" "${out}" |
      awk '/ℹ pass / { print $3; exit }'
  )
  fail=$(
    printf "%s\n" "${out}" |
      awk '/ℹ fail / { print $3; exit }'
  )

  if [ "${rc}" -eq 0 ] && [ "${fail:-0}" = "0" ]; then
    printf "PASS test (%s/%s passed) [%s]\n" \
      "${pass:-0}" "${total:-?}" "$(fmt_time "${ms}")"
    return 0
  fi

  printf "FAIL test (%s/%s passed) [%s]\n" \
    "${pass:-0}" "${total:-?}" "$(fmt_time "${ms}")"
  fail_blk=$(
    printf "%s\n" "${out}" |
      awk 'f || /failing tests:/ { f=1; print }'
  )
  printf "%s\n" "${fail_blk:-$out}"
  return 1
}

check_build() {
  local t0 t1 ms out rc html_n
  t0=$(now_ms)
  if out=$(npm --prefix tools run build 2>&1); then
    rc=0
  else
    rc=$?
  fi
  t1=$(now_ms)
  ms=$((t1 - t0))

  if [ "${rc}" -eq 0 ]; then
    html_n=$(
      printf "%s\n" "${out}" | grep -c 'optimized' || true
    )
    printf "PASS build (dist/ ok, %s html) [%s]\n" \
      "${html_n}" "$(fmt_time "${ms}")"
    return 0
  fi

  printf "FAIL build [%s]\n" "$(fmt_time "${ms}")"
  printf "%s\n" "${out}"
  return 1
}

CHECKS=(lint fmt cols emoji sh py test build)

for arg in "$@"; do
  case "${arg}" in
    --fast)
      CHECKS=(lint fmt cols emoji sh py test)
      ;;
    --only=*)
      IFS=',' read -r -a CHECKS <<< "${arg#--only=}"
      ;;
    *)
      printf "Unknown option: %s\n" "${arg}" >&2
      exit 2
      ;;
  esac
done

for name in "${CHECKS[@]}"; do
  case "${name}" in
    lint|fmt|cols|emoji|sh|py|test|build) ;;
    *)
      printf "Unknown check: %s\n" "${name}" >&2
      exit 2
      ;;
  esac
done

total_t0=$(now_ms)
failed=0

for name in "${CHECKS[@]}"; do
  if ! "check_${name}"; then
    failed=$((failed + 1))
  fi
done

total_ms=$(($(now_ms) - total_t0))
total_n=${#CHECKS[@]}

if [ "${failed}" -eq 0 ]; then
  printf "RESULT: PASS (%d/%d checks, %s)\n" \
    "${total_n}" "${total_n}" "$(fmt_time "${total_ms}")"
  exit 0
fi

printf "RESULT: FAIL (%d/%d failed, %s)\n" \
  "${failed}" "${total_n}" "$(fmt_time "${total_ms}")"
exit 1
