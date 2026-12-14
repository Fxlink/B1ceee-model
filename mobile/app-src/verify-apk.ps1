$bt = Join-Path $env:TEMP 'pptloop-build\sdk\build-tools\34.0.0'
$apk = (Get-ChildItem 'D:\B1ceee\B1ceee-model\mobile' -Filter *.apk | Select-Object -First 1).FullName
Write-Host ("APK: {0}" -f $apk)
& "$bt\apksigner.bat" verify --verbose $apk
