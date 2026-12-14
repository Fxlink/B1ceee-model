$t = Join-Path $env:TEMP 'pptloop-build'
$check = @(
  "$t\sdk\build-tools\34.0.0\aapt2.exe",
  "$t\sdk\build-tools\34.0.0\d8.bat",
  "$t\sdk\build-tools\34.0.0\zipalign.exe",
  "$t\sdk\build-tools\34.0.0\apksigner.bat",
  "$t\sdk\platforms\android-34\android.jar",
  "$t\x-jdk17\jdk-17.0.2\bin\javac.exe",
  "$t\x-jdk17\jdk-17.0.2\bin\keytool.exe"
)
foreach ($c in $check) { "{0}  {1}" -f (Test-Path $c), $c }
