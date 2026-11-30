#!/bin/sh
# Built by Hari - MIT License
cd "$(dirname "$0")/.." && git config core.hooksPath scripts/hooks && chmod +x scripts/hooks/pre-push scripts/*.sh && echo "hooksPath set to scripts/hooks"
