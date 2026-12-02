# Built by Hari - MIT License
# Static checks for the scripts that run ELEVATED (and the collector the elevated task runs). Prints one JSON object: { "<file>": { parse: [...], shadow: [...], bareExe: [...] } }.
#   parse    parser errors under THIS PowerShell (the tests run it under Windows PowerShell 5.1, which is what the elevated scripts use)
#   shadow   an assignment / foreach variable whose name is a script parameter. PowerShell names are case-insensitive, so `$spec = ...` overwrites the [string]
#            parameter $Spec (that broke the sensor setup) and `$action = ...` hits the [ValidateSet] parameter $Action. Inside a function it is a new local: allowed.
#   bareExe  a system tool called by name (icacls, reg, powercfg, schtasks, ...): an elevated process must use an absolute System32 path, never a PATH lookup.
# Used by electron/test/elevated-scripts.test.js.
param([Parameter(Mandatory)][string]$List)   # file paths separated by |
$bare = 'icacls', 'reg', 'powercfg', 'schtasks', 'sc', 'net', 'netsh', 'takeown', 'cmd', 'whoami', 'tasklist', 'taskkill', 'sfc', 'dism', 'ipconfig', 'wevtutil', 'bcdedit', 'cipher'
$out = [ordered]@{}
foreach ($f in ($List -split '[|]' | Where-Object { $_ })) {
    $tokens = $null; $errs = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$tokens, [ref]$errs)
    $params = @()
    if ($ast.ParamBlock) { $params = @($ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath.ToLowerInvariant() }) }
    $inFunction = { param($n) $p = $n.Parent; while ($p) { if ($p -is [System.Management.Automation.Language.FunctionDefinitionAst]) { return $true }; $p = $p.Parent }; return $false }
    $shadow = @()
    foreach ($a in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.AssignmentStatementAst] }, $true)) {
        $l = $a.Left
        while ($l -is [System.Management.Automation.Language.ConvertExpressionAst] -or $l -is [System.Management.Automation.Language.AttributedExpressionAst]) { $l = $l.Child }
        if ($l -is [System.Management.Automation.Language.VariableExpressionAst] -and $params -contains $l.VariablePath.UserPath.ToLowerInvariant() -and -not (& $inFunction $a)) {
            $shadow += "line $($a.Extent.StartLineNumber): `$$($l.VariablePath.UserPath)"
        }
    }
    foreach ($fe in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.ForEachStatementAst] }, $true)) {
        if ($params -contains $fe.Variable.VariablePath.UserPath.ToLowerInvariant() -and -not (& $inFunction $fe)) { $shadow += "line $($fe.Extent.StartLineNumber): foreach `$$($fe.Variable.VariablePath.UserPath)" }
    }
    $bareExe = @()
    foreach ($c in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)) {
        $n = $c.GetCommandName()
        if ($n -and $bare -contains ($n.ToLowerInvariant() -replace '\.exe$', '')) { $bareExe += "line $($c.Extent.StartLineNumber): $n" }
    }
    $out[$f] = [ordered]@{ parse = @($errs | ForEach-Object { "line $($_.Extent.StartLineNumber): $($_.Message)" }); shadow = $shadow; bareExe = $bareExe }
}
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Depth 4 -Compress))
