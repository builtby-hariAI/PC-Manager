# Built by Hari - MIT License
<#
.SYNOPSIS  Points Ollama's model folder at -ModelsDir using the HariAI settings script (ollama-db-set.py). Not admin. Supports -WhatIf (runs the script's --dry-run only).
.DESCRIPTION  The Python script backs up db.sqlite into <BackupDir>\reg-backups first and refuses if Ollama is running. Only offered when HariAI is installed. Runs Python isolated (-I).
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'),
      [Parameter(Mandatory)][string]$ModelsDir,
      [Parameter(Mandatory)][string]$ToolkitScript)
if (-not (Test-Path -LiteralPath $ToolkitScript -PathType Leaf)) { throw "Settings script not found: $ToolkitScript. Nothing was changed." }
$a = @('-I', $ToolkitScript, '--models', $ModelsDir, '--log-dir', $BackupDir)
if ($WhatIfPreference) { $a += '--dry-run' }
elseif (-not $PSCmdlet.ShouldProcess('Ollama settings (db.sqlite)', "Set model folder to $ModelsDir")) { return }
& python @a
if ($LASTEXITCODE -ne 0) { throw "The Ollama settings script stopped with exit code $LASTEXITCODE. Nothing more was done." }
