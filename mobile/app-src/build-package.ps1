Set-Location 'D:\B1ceee\B1ceee-model'
& python deploy.py build --note '手机端抽屉导航+窄屏自适应；配套内网 WebView 套壳 APK'
Write-Host "build exit=$LASTEXITCODE"
