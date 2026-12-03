$ErrorActionPreference = 'Stop'
$project = 'C:\Users\kiich\Documents\pulseroom'
$log = Join-Path $project 'install-pulseroom-deps.log'
$env:Path = 'C:\Program Files\nodejs;C:\Program Files\Git\cmd;C:\Program Files\Git\bin;C:\Users\kiich\AppData\Roaming\npm;' + $env:Path
Set-Content -Path $log -Value ('start ' + (Get-Date).ToString('s'))
Set-Location $project
& 'C:\Users\kiich\AppData\Roaming\npm\pnpm.cmd' install --frozen-lockfile *>&1 | Tee-Object -FilePath $log -Append
if ($LASTEXITCODE -ne 0) { Add-Content -Path $log -Value ('failed ' + $LASTEXITCODE); exit $LASTEXITCODE }
Add-Content -Path $log -Value ('done ' + (Get-Date).ToString('s'))
