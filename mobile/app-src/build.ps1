# Xiaobing first-step APK build script (manual toolchain: aapt2 + javac + d8 + zipalign + apksigner)
# Reuses the already-extracted Android toolchain under $env:TEMP\pptloop-build; no Android Studio / Gradle.
$ErrorActionPreference = 'Stop'

$src    = Split-Path -Parent $MyInvocation.MyCommand.Path
$work   = "$env:TEMP\xiaobing-apk-build\work"
$tool   = "$env:TEMP\pptloop-build"
$sdk    = "$tool\sdk"
$jdk    = "$tool\x-jdk17\jdk-17.0.2"
$bt     = "$sdk\build-tools\34.0.0"
$ajar   = "$sdk\platforms\android-34\android.jar"
$apkName = [char]0x5C0F + [char]0x51B0 + [char]0x7B2C + [char]0x4E00 + [char]0x6B65 + "_v1.5.apk"
$out    = Join-Path (Split-Path -Parent $src) $apkName

if (-not (Test-Path $bt)) { throw "Android build-tools not found: $bt" }
if (-not (Test-Path $ajar)) { throw "android.jar not found: $ajar" }

$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$bt;$env:PATH"

if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Path $work,"$work\gen","$work\classes","$work\dex" -Force | Out-Null

Write-Host "==> 1/7 aapt2 compile"
& "$bt\aapt2.exe" compile --dir "$src\res" -o "$work\res.zip"
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

Write-Host "==> 2/7 aapt2 link"
& "$bt\aapt2.exe" link -o "$work\app.ap_" -I $ajar --manifest "$src\AndroidManifest.xml" -R "$work\res.zip" --auto-add-overlay --java "$work\gen" --min-sdk-version 21 --target-sdk-version 28 --version-code 6 --version-name "1.5"
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "==> 3/7 javac"
$javaFiles = @()
$javaFiles += Get-ChildItem "$src\src" -Recurse -Filter *.java | ForEach-Object { $_.FullName }
$javaFiles += Get-ChildItem "$work\gen" -Recurse -Filter *.java | ForEach-Object { $_.FullName }
& "$jdk\bin\javac.exe" -encoding UTF-8 -source 8 -target 8 -nowarn -bootclasspath $ajar -classpath $ajar -d "$work\classes" @javaFiles
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "==> 4/7 d8 dex"
$classes = @(Get-ChildItem "$work\classes" -Recurse -Filter *.class | ForEach-Object { $_.FullName })
& "$bt\d8.bat" --release --min-api 21 --lib $ajar --output "$work\dex" @classes
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "==> 5/7 package + align"
Copy-Item "$work\app.ap_" "$work\unsigned.apk" -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$work\unsigned.apk", 'Update')
[void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$work\dex\classes.dex", "classes.dex", [System.IO.Compression.CompressionLevel]::Optimal)
$zip.Dispose()
& "$bt\zipalign.exe" -p -f 4 "$work\unsigned.apk" "$work\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "==> 6/7 generate keystore and sign"
# Keystore lives next to the project (NOT in the wiped work dir), so every build
# shares one key and a new build can upgrade the installed app instead of failing.
$ks = Join-Path $src 'release.keystore'
if (-not (Test-Path $ks)) {
    & "$jdk\bin\keytool.exe" -genkeypair -keystore $ks -alias xiaobing -keyalg RSA -keysize 2048 -validity 10950 -storetype PKCS12 -storepass xb2026 -keypass xb2026 -dname "CN=Xiaobing, O=UT, C=CN"
    if ($LASTEXITCODE -ne 0) { throw "keytool failed" }
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:xb2026 --key-pass pass:xb2026 --v1-signing-enabled true --v2-signing-enabled true --v3-signing-enabled true --out $out "$work\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

Write-Host "==> 7/7 verify"
& "$bt\apksigner.bat" verify --verbose $out
& "$bt\aapt2.exe" dump badging $out | Select-String -Pattern 'package|application-label|sdkVersion|launchable-activity'

$sizeMB = [math]::Round((Get-Item $out).Length/1MB, 2)
Write-Host ""
Write-Host ("APK product: {0}  ({1} MB)" -f $out, $sizeMB)

