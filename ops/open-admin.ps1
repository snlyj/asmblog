#requires -version 5.1
[CmdletBinding()]
param([string]$Path = '/')

$ErrorActionPreference = 'Stop'
$siteName = ''  # e.g. blog.example.org
$originIp = ''  # e.g. 192.0.2.10
# Set both pins in this trusted local script before launching the browser.
if (-not $siteName -or -not $originIp) {
    throw 'Set the public hostname and its independently verified origin IPv4 address in open-admin.ps1.'
}
$ip = $null
if (-not [Net.IPAddress]::TryParse($originIp, [ref]$ip) -or
    $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or $ip.ToString() -cne $originIp) {
    throw 'Set a dotted IPv4 address for the pinned origin.'
}
if (-not $Path.StartsWith('/') -or $Path.StartsWith('//') -or $Path -match '[\\"?#\p{Cc}]') {
    throw 'Specify a site path beginning with one slash, such as /gallery/.'
}
$url = [uri]::new("https://$siteName$Path")
if ($url.Scheme -cne 'https' -or $url.Authority -cne $siteName -or $url.UserInfo) {
    throw 'The URL must belong to the configured HTTPS site.'
}

$programDirs = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)
$browsers = 'Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe'
foreach ($relativeExe in $browsers) {
    foreach ($dir in $programDirs) {
        if (-not $dir) { continue }
        $exe = Join-Path $dir $relativeExe
        if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { continue }

        # A separate instance keeps normal browsing, sessions and proxy settings independent.
        $browserName = [IO.Path]::GetFileNameWithoutExtension($exe)
        $profile = Join-Path $env:LOCALAPPDATA "AsmBlog\AdminBrowser\$browserName"
        $options = @(
            "--user-data-dir=`"$profile`""
            "--host-resolver-rules=`"MAP $siteName $originIp`""
            '--no-proxy-server'
            '--no-first-run'
            '--no-default-browser-check'
            '--new-window'
            $url.AbsoluteUri
        )
        Start-Process -FilePath $exe -ArgumentList $options
        return
    }
}
throw 'Install Microsoft Edge or Google Chrome to open the pinned admin browser.'
