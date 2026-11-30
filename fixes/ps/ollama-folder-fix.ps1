# Built by Hari - MIT License
<#
.SYNOPSIS  Points Ollama's model folder at -ModelsDir using Hari-Toolkit's ollama-db-set.py. Not admin. Supports -WhatIf (passes --dry-run).
.DESCRIPTION  Only offered when HariAI is installed. The Python script backs up db.sqlite into -BackupDir first and refuses if Ollama is running.
#>
[CmdletBinding(SupportsShouldProcess)]
param([string]$BackupDir = (Join-Path $env:TEMP 'pcm-fix-backup'),
      [Parameter(Mandatory)][string]$ModelsDir,
      [Parameter(Mandatory)][string]$ToolkitScript)
$a = @($ToolkitScript, '--models', $ModelsDir, '--log-dir', $BackupDir)
if ($WhatIfPreference) { $a += '--dry-run' }
& python @a
