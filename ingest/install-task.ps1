# Register the daily "WeRead -> second brain" sync task.
# Run once in a normal PowerShell window (no admin needed):
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-task.ps1

$ErrorActionPreference = 'Stop'

$script = 'C:\Users\duanh\Documents\deepseek-harness\brain\plugin\ingest\sync-weread.ps1'
$name = 'DSH-Weread-Sync'

if (-not (Test-Path $script)) {
    throw "sync script not found: $script"
}

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Daily -At 21:30
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)

Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
    -Description 'Sync WeRead highlights into the second brain and refresh the index' -Force | Out-Null

Write-Host "registered: $name (daily 21:30)"
Get-ScheduledTask -TaskName $name | Select-Object TaskName, State
