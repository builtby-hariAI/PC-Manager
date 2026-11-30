#!/bin/sh
# Built by Hari - MIT License
# Mac twin of scan.ps1: gitleaks (if present), scripts/scan-names.txt (gitignored), built-in regexes.
# Reports file:line only, never the matched text.
cd "$(dirname "$0")/.." || exit 1
fail=0
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks detect --source . --redact --no-banner || fail=1
else
  echo "gitleaks not installed, skipped (brew install gitleaks)"
fi
names="${1:-scripts/scan-names.txt}"
files=$(git ls-files -co --exclude-standard | grep -v -E 'scripts/scan\.(sh|ps1)$|package-lock\.json$|\.(png|ico|icns|zip|exe|dmg|blockmap)$')
if [ -f "$names" ]; then
  out=$(echo "$files" | xargs grep -n -I -i -F -f "$names" 2>/dev/null | cut -d: -f1,2 | sed 's/$/ [name list]/')
  if [ -n "$out" ]; then echo "$out"; fail=1; fi
else
  echo "No name list ($names), name check skipped."
fi
rx='-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,}|sk-(ant-)?[A-Za-z0-9_-]{32,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}'
out=$(echo "$files" | xargs grep -n -I -E "$rx" 2>/dev/null | cut -d: -f1,2 | sed 's/$/ [secret pattern]/')
if [ -n "$out" ]; then echo "$out"; fail=1; fi
if [ $fail -eq 0 ]; then echo "scan OK"; else echo "scan FAILED"; exit 1; fi
