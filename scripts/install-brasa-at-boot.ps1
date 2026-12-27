param([Parameter(Mandatory)][string]$Account)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$result = Join-Path $root '.tmp\brasa-startup-install.log'
$taskName = 'BRasa - Iniciar no Windows'
try {
    $launcher = Join-Path $root 'INICIAR BRASA TV.vbs'
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\wscript.exe') `
        -Argument ('"{0}" /silent' -f $launcher) -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $trigger.Delay = 'PT20S'
    $principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType S4U -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
        -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
        -Principal $principal -Description 'Inicia o BRasa TV antes de entrar no Windows.' -Force | Out-Null
    'Tarefa de inicialização criada.' | Set-Content -LiteralPath $result -Encoding UTF8
} catch {
    $_.Exception.Message | Set-Content -LiteralPath $result -Encoding UTF8
    exit 1
}
