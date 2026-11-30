# Built by Hari - MIT License
# Point this clone at scripts/hooks so `git push` runs test + scan (replaces CI).
Set-Location (Split-Path $PSScriptRoot -Parent)
git config core.hooksPath scripts/hooks
'hooksPath set to scripts/hooks'
