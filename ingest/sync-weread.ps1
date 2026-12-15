# WeRead -> second brain daily sync.
# Invoked by scheduled task DSH-Weread-Sync; log appended to ingest\weread-sync.log
# Keep this file ASCII-only: a previous version was saved as double-encoded text
# and lost a quote, so Windows PowerShell failed to parse it on every run.

$ErrorActionPreference = 'Continue'
$py = 'C:\Users\duanh\AppData\Local\Programs\Python\Python312\python.exe'
$script = 'C:\Users\duanh\Documents\deepseek-harness\brain\plugin\ingest\weread_sync.py'
$log = 'C:\Users\duanh\Documents\deepseek-harness\brain\plugin\ingest\weread-sync.log'

$env:PYTHONIOENCODING = 'utf-8'
$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
"[{0}] start" -f $stamp | Out-File -FilePath $log -Append -Encoding utf8

& $py $script *>> $log
$code = $LASTEXITCODE

$stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
"[{0}] end exit={1}" -f $stamp, $code | Out-File -FilePath $log -Append -Encoding utf8
exit $code
