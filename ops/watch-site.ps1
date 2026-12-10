#requires -version 5.1
[CmdletBinding(DefaultParameterSetName='Poll')]
param(
    [Parameter(Mandatory)][string]$StateDir,
    [Parameter(Mandatory,ParameterSetName='Poll')][uri]$SiteOrigin,
    [Parameter(Mandatory,ParameterSetName='Poll')]
    [ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]*@[A-Za-z0-9][A-Za-z0-9.-]*$')][string]$SshHost,
    [Parameter(Mandatory,ParameterSetName='Poll')][string]$IdentityFile,
    [Parameter(Mandatory,ParameterSetName='Poll')][string]$KnownHostsFile,
    [Parameter(Mandatory,ParameterSetName='Desktop')][switch]$DeliverPending,
    [switch]$NoNotification
)

$ErrorActionPreference = 'Stop'
$originIssues = @('asmblog.service', 'caddy.service', 'asmblog-trafficgate.service', 'asmblog-ingress.service',
    'homepage', 'backup', 'disk', 'export_disk', 'health_monitor', 'permanent_backup', 'ssh_failures', 'studio_login_rejections', 'web_denials', 'web_errors',
    'ssh_audit', 'web_audit', 'web_audit_gap', 'web_audit_backlog', 'ssh_guard', 'integrity', 'domain_dns', 'domain_dns_probe')
$securityEvents = @('new_admin_login', 'studio_login', 'backup_download', 'studio_write')

function Get-WebPrefix($Client, [uri]$Url) {
    # Never download full pages or retain bodies. The expected markers sit near the top.
    $until = [Diagnostics.Stopwatch]::StartNew()
    $result = $Client.GetAsync($Url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    try {
        $status = [int]$result.StatusCode
        $body = ''
        if ($status -eq 200 -and $result.Content.Headers.ContentType.MediaType -eq 'text/html') {
            $stream = $result.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $buf = [byte[]]::new(32768)
            $used = 0
            while ($used -lt $buf.Length) {
                $read = $stream.ReadAsync($buf, $used, $buf.Length - $used)
                if (-not $read.Wait([Math]::Max(0, 10000 - [int]$until.ElapsedMilliseconds))) {
                    throw 'HTTPS body timeout.'
                }
                if (-not $read.Result) { break }
                $used += $read.Result
            }
            $body = [Text.Encoding]::UTF8.GetString($buf, 0, $used)
        }
        return [pscustomobject]@{ Code=$status; Location=[string]$result.Headers.Location; Body=$body }
    } finally {
        $result.Dispose()
    }
}

function Test-SitePage($Client, [uri]$Origin) {
    $page = Get-WebPrefix $Client $Origin
    if ($page.Code -eq 200) {
        return ($page.Body.Contains('/static/sky-ribbon.css') -and $page.Body.Contains('<section class="hero-card reveal">')) -or
            ($page.Body.Contains('/static/style.css') -and $page.Body.Contains('<section class="hero">'))
    }
    if ($page.Code -ne 303 -or -not $page.Location) { return $false }
    $verify = [uri]::new($Origin, $page.Location)
    if ($verify.Authority -cne $Origin.Authority -or $verify.Scheme -ne 'https' -or $verify.UserInfo -or
        $verify.Fragment -or $verify.PathAndQuery -ine '/__verify/?next=%2F') { return $false }
    $form = Get-WebPrefix $Client $verify
    return $form.Code -eq 200 -and $form.Body.Contains('<form method="post" action="/__verify/check">') -and
        $form.Body.Contains('name="token"') -and $form.Body.Contains('name="answer"')
}

function Test-PublicSite([uri]$Origin) {
    Add-Type -AssemblyName System.Net.Http
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::SystemDefault
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $handler.UseProxy = $false
    $client = [Net.Http.HttpClient]::new($handler)
    try {
        $client.Timeout = [TimeSpan]::FromSeconds(10)
        $client.DefaultRequestHeaders.Accept.ParseAdd('text/html')
        $client.DefaultRequestHeaders.UserAgent.ParseAdd('AsmBlog-Monitor/1.0')
        return Test-SitePage $client $Origin
    } finally {
        $client.Dispose()
    }
}

function Get-OriginStatus {
    # Same forced-command key and pinned host file as the verified backup pull.
    $pin = (Get-Item -LiteralPath $KnownHostsFile).FullName.Replace('\', '/').Replace('%', '%%')
    $key = (Get-Item -LiteralPath $IdentityFile).FullName
    $argsList = @('-T', '-F', 'NUL', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'StrictHostKeyChecking=yes',
        '-o', 'UpdateHostKeys=no', '-o', 'GlobalKnownHostsFile=none', '-o', ('UserKnownHostsFile="' + $pin + '"'),
        '-o', 'ConnectTimeout=8', '-i', $key, $SshHost, 'status')
    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo.FileName = "$env:SystemRoot\System32\OpenSSH\ssh.exe"
    $proc.StartInfo.Arguments = ($argsList | ForEach-Object {
        '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
    }) -join ' '
    $proc.StartInfo.UseShellExecute = $false
    $proc.StartInfo.CreateNoWindow = $true
    $proc.StartInfo.RedirectStandardInput = $true
    $proc.StartInfo.RedirectStandardOutput = $true
    $proc.StartInfo.RedirectStandardError = $true
    $started = $false
    try {
        $started = $proc.Start()
        $proc.StandardInput.Close()
        $errors = $proc.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $buf = [char[]]::new(16385)
        $used = 0
        while ($used -lt $buf.Length) {
            $read = $proc.StandardOutput.ReadAsync($buf, $used, $buf.Length - $used)
            if (-not $read.Wait([Math]::Max(0, 15000 - [int]$clock.ElapsedMilliseconds))) { throw 'SSH timeout.' }
            if (-not $read.Result) { break }
            $used += $read.Result
        }
        if ($used -eq $buf.Length -or -not $proc.WaitForExit([Math]::Max(0, 15000 - [int]$clock.ElapsedMilliseconds)) -or
            $proc.ExitCode -ne 0) { throw 'SSH status unavailable.' }
        return [string]::new($buf, 0, $used) | ConvertFrom-Json -ErrorAction Stop
    } finally {
        if ($started -and -not $proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
        $proc.Dispose()
    }
}

function New-WatchState {
    return [pscustomobject]@{
        version=1; last_poll=0; last_origin=0; next_id=1; delivered=0
        checks=[pscustomobject]@{}; event_times=[pscustomobject]@{}; history=@()
    }
}

function Add-WatchEvent($State, [string]$Key, [string]$Event, [long]$Now) {
    $entry = [pscustomobject]@{ id=$State.next_id; at=$Now; check=$Key; event=$Event }
    $State.next_id++
    $State.history = @(@($State.history) + $entry | Select-Object -Last 256)
}

function Update-WatchCondition($State, [string]$Key, [bool]$Bad, [long]$Now, [int]$OpenSamples=2) {
    $row = $State.checks.PSObject.Properties[$Key]
    if ($null -eq $row) {
        $State.checks | Add-Member NoteProperty $Key ([pscustomobject]@{ active=$false; streak=0 })
    }
    $condition = $State.checks.$Key
    if ($Bad -eq $condition.active) { $condition.streak = 0; return }
    $condition.streak++
    $needed = if ($Bad) { $OpenSamples } else { 2 }
    if ($condition.streak -ge $needed) {
        $condition.active = $Bad
        $condition.streak = 0
        $event = if ($Bad) { 'ALERT' } else { 'RECOVERY' }
        Add-WatchEvent $State $Key $event $Now
    }
}

function Save-WatchState($State, [string]$Path) {
    $tmp = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllText($tmp, ($State | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, [Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($tmp, $Path) }
    } finally {
        [IO.File]::Delete($tmp)
    }
}

function Send-PendingDesktop($State) {
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    if ($session -le 0 -or -not [Environment]::UserInteractive) { return $false }
    $pending = @($State.history | Where-Object { $_.id -gt $State.delivered })
    if (-not $pending.Count) { return $false }
    if (-not ('AsmBlogDesktop' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AsmBlogDesktop {
    [DllImport("wtsapi32.dll")]
    private static extern bool WTSQuerySessionInformation(IntPtr server, int session, int info, out IntPtr value, out int size);
    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(IntPtr value);
    public static bool IsActive(int session) {
        IntPtr value;
        int size;
        if (!WTSQuerySessionInformation(IntPtr.Zero, session, 8, out value, out size)) return false;
        try { return size == 4 && Marshal.ReadInt32(value) == 0; }
        finally { WTSFreeMemory(value); }
    }
}
'@
    }
    if (-not [AsmBlogDesktop]::IsActive($session)) { return $false }
    $lines = @("AsmBlog monitor - $($pending.Count) new event(s)")
    foreach ($entry in ($pending | Select-Object -Last 6)) {
        $when = [DateTimeOffset]::FromUnixTimeSeconds($entry.at).ToString('MM-dd HH:mm')
        $lines += "$when UTC  $($entry.event)  $($entry.check)"
    }
    # Only target this signed-in Windows session. Session 0 keeps events queued.
    & "$env:SystemRoot\System32\msg.exe" $session /time:600 ($lines -join [Environment]::NewLine) 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    $State.delivered = $pending[-1].id
    return $true
}

function Test-UnixTime($Value) {
    return ($Value -is [int] -or $Value -is [long]) -and $Value -ge 0
}

function Test-OriginSnapshot($Snapshot, [long]$Now) {
    if ($null -eq $Snapshot -or -not (Test-UnixTime $Snapshot.checked_at) -or
        $Snapshot.checked_at -lt $Now - 720 -or $Snapshot.checked_at -gt $Now + 120 -or
        $Snapshot.issues -isnot [pscustomobject]) { return $false }
    if (@($Snapshot.issues.PSObject.Properties | Where-Object { $_ }).Count -gt 64) { return $false }
    if ($null -ne $Snapshot.security_events) {
        if ($Snapshot.security_events -isnot [pscustomobject]) { return $false }
        foreach ($key in $securityEvents) {
            $timestamp = $Snapshot.security_events.PSObject.Properties[$key]
            if ($timestamp -and (-not (Test-UnixTime $timestamp.Value) -or $timestamp.Value -gt $Now + 120)) {
                return $false
            }
        }
    }
    return $true
}

function Update-OriginSnapshot($State, $Snapshot, [long]$Now) {
    # A reread of the same five-minute snapshot is not a second observation.
    if ($Snapshot.checked_at -le $State.last_origin) { return }
    $seen = @($Snapshot.issues.PSObject.Properties | ForEach-Object { $_.Name } | Where-Object { $_ })
    foreach ($key in $originIssues) {
        Update-WatchCondition $State $key ($key -in $seen) $Now
    }
    $other = @($seen | Where-Object { $_ -notin $originIssues })
    Update-WatchCondition $State 'other_origin_issue' ($other.Count -gt 0) $Now
    if ($null -ne $Snapshot.security_events) {
        foreach ($key in $securityEvents) {
            $value = $Snapshot.security_events.PSObject.Properties[$key]
            if ($null -eq $value) { continue }
            $saved = $State.event_times.PSObject.Properties[$key]
            if ($null -eq $saved) {
                $State.event_times | Add-Member NoteProperty $key $value.Value
            } elseif ($value.Value -gt $saved.Value) {
                $State.event_times.$key = $value.Value
                $severity = if ($key -eq 'new_admin_login') { 'SECURITY' } else { 'ACTIVITY' }
                Add-WatchEvent $State $key $severity $value.Value
            }
        }
    }
    $State.last_origin = $Snapshot.checked_at
}

function Invoke-WatchPoll($State) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    try { $publicOk = Test-PublicSite $SiteOrigin } catch { $publicOk = $false }
    try { $snapshot = Get-OriginStatus } catch { $snapshot = $null }
    $sourceOk = (Test-OriginSnapshot $snapshot $now) -and ($snapshot.checked_at -ge $State.last_origin)
    if ($State.last_poll -and $now -gt $State.last_poll + 900) {
        Add-WatchEvent $State 'observer_offline' 'GAP' $now
        # Before the gap the checks may have had only one half of a debounce pair.
        foreach ($row in $State.checks.PSObject.Properties) { $row.Value.streak = 0 }
    }
    Update-WatchCondition $State 'public_https' (-not $publicOk) $now
    Update-WatchCondition $State 'origin_status' (-not $sourceOk) $now
    if ($sourceOk) { Update-OriginSnapshot $State $snapshot $now }
    $State.last_poll = $now
}

if (-not $DeliverPending -and (-not $SiteOrigin.IsAbsoluteUri -or $SiteOrigin.Scheme -ne 'https' -or
    $SiteOrigin.UserInfo -or $SiteOrigin.PathAndQuery -ne '/' -or $SiteOrigin.Fragment)) {
    throw 'SiteOrigin must be an HTTPS origin without a path, credentials, query or fragment.'
}

$dir = [IO.Directory]::CreateDirectory($StateDir).FullName
$stateFile = Join-Path $dir 'watch-state.json'
$lockFile = Join-Path $dir '.watch.lock'
$wait = [Diagnostics.Stopwatch]::StartNew()
do {
    try {
        $lock = [IO.File]::Open($lockFile, 'OpenOrCreate', 'ReadWrite', 'None')
        break
    } catch [IO.IOException] {
        if (($_.Exception.HResult -band 65535) -notin @(32, 33)) { throw }
        # An interactive sign-in may overlap the unattended HTTPS and SSH requests.
        if (-not $DeliverPending -or $wait.Elapsed.TotalSeconds -ge 45) { return }
        Start-Sleep -Milliseconds 500
    }
} while ($true)
try {
    if ([IO.File]::Exists($stateFile)) {
        $state = [IO.File]::ReadAllText($stateFile) | ConvertFrom-Json
        if ($state.version -ne 1) { throw 'Unrecognized monitor history format.' }
    } else {
        $state = New-WatchState
    }
    if (-not $DeliverPending) {
        Invoke-WatchPoll $state
        # Persist each transition before any desktop notice.
        Save-WatchState $state $stateFile
    }
    if (-not $NoNotification -and (Send-PendingDesktop $state)) { Save-WatchState $state $stateFile }
} finally {
    $lock.Dispose()
}
