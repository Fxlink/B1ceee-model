Add-Type -AssemblyName System.IO.Compression.FileSystem
$apk = 'D:\B1ceee\B1ceee-model\release\xiaobing-v2.3.19.zip'
$z = [System.IO.Compression.ZipFile]::OpenRead($apk)
$n = $z.Entries.FullName
Write-Host ("entries: {0}; mobile excluded: {1}" -f $n.Count, -not [bool]($n | Where-Object { $_ -like 'mobile/*' }))
$e = $z.Entries | Where-Object { $_.FullName -eq 'xiaobing/index.html' }
$sr = New-Object System.IO.StreamReader($e.Open())
$h = $sr.ReadToEnd(); $sr.Close()
$z.Dispose()
Write-Host ("html css bust: {0}" -f $h.Contains('style.css?v=2.3.19'))
Write-Host ("html app.js bust: {0}" -f $h.Contains('app.js?v=2.3.19'))
