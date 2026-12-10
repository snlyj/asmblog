#requires -version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$BackupDir,
    [Parameter(Mandatory)][string]$IdentityFile,
    [Parameter(Mandatory)][string]$KnownHostsFile,
    [Parameter(Mandatory)]
    [ValidatePattern('^[A-Za-z0-9_][A-Za-z0-9_.-]*@(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9a-fA-F:.%]+\])$')]
    [string]$SshHost,
    [string]$SshExe = "$env:SystemRoot\System32\OpenSSH\ssh.exe"
)

$ErrorActionPreference = 'Stop'
$targetDir = [IO.Directory]::CreateDirectory($BackupDir).FullName
$identityPath = (Get-Item -LiteralPath $IdentityFile).FullName
$knownPath = (Get-Item -LiteralPath $KnownHostsFile).FullName.Replace('\', '/').Replace('%', '%%')
$sshPath = (Get-Item -LiteralPath $SshExe).FullName

# Windows PowerShell 5.1 has ProcessStartInfo.Arguments but no ArgumentList.
function ConvertTo-ProcessArgument([string]$Value) {
    $quoted = $Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $quoted + '"'
}

function Invoke-BackupSsh([string]$Command, [IO.Stream]$Destination, [long]$ExpectedSize) {
    $sshArgs = @(
        '-T', '-F', 'NUL', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'ForwardAgent=no', '-o', 'StrictHostKeyChecking=yes', '-o', 'UpdateHostKeys=no',
        '-o', 'GlobalKnownHostsFile=none', '-o', ('UserKnownHostsFile="' + $knownPath + '"'),
        '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
        '-i', $identityPath, $SshHost, $Command
    )
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $sshPath
    $start.Arguments = ($sshArgs | ForEach-Object { ConvertTo-ProcessArgument $_ }) -join ' '
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $start
    $started = $false
    try {
        $started = $proc.Start()
        if (-not $started) { throw 'Could not start SSH.' }
        $proc.StandardInput.Close()
        $errorText = $proc.StandardError.ReadToEndAsync()
        if ($null -eq $Destination) {
            $manifest = $proc.StandardOutput.ReadToEnd()
        } else {
            $buffer = [byte[]]::new(65536)
            [long]$total = 0
            $source = $proc.StandardOutput.BaseStream
            while (($count = $source.Read($buffer, 0, $buffer.Length)) -gt 0) {
                if ($count -gt ($ExpectedSize - $total)) { throw "Oversize response for $Command." }
                $Destination.Write($buffer, 0, $count)
                $total += $count
            }
        }
        $proc.WaitForExit()
        $diagnostic = $errorText.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) { throw "SSH $Command failed ($($proc.ExitCode)). $diagnostic" }
        if ($null -eq $Destination) { return $manifest }
        if ($total -ne $ExpectedSize) { throw "Incomplete response for $Command ($total of $ExpectedSize bytes)." }
    } finally {
        if ($started -and -not $proc.HasExited) {
            $proc.Kill()
            $proc.WaitForExit()
        }
        $proc.Dispose()
    }
}

function Test-Archive([string]$Path, [long]$Size, [string]$Digest) {
    return [IO.File]::Exists($Path) -and ([IO.FileInfo]::new($Path)).Length -eq $Size -and
        (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Digest
}

# Keep 30 UTC calendar dates and at least seven distinct verified backup dates.
# Only this client's date-and-digest filenames are eligible, including older
# versions for a date whose encrypted archive was subsequently regenerated.
function Remove-ExpiredBackups([string]$Directory, [hashtable]$VerifiedManifest) {
    $byDate = @{}
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $cutoff = [datetime]::UtcNow.Date.AddDays(-29).ToString('yyyyMMdd', $culture)
    foreach ($file in (Get-ChildItem -LiteralPath $Directory -File)) {
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($file.Name -cnotmatch '\Aasmblog-([0-9]{8})-([a-f0-9]{64})\.tar\.gz\.cms\z') { continue }
        $day = $Matches[1]
        $digest = $Matches[2]
        $parsedDay = [datetime]::MinValue
        if (-not [datetime]::TryParseExact($day, 'yyyyMMdd', $culture,
                [Globalization.DateTimeStyles]::None, [ref]$parsedDay)) { continue }
        $byDate[$day] += @(@{ File = $file; Digest = $digest })
    }
    $goodDates = 0
    foreach ($day in ($byDate.Keys | Sort-Object -Descending)) {
        $prune = $day -lt $cutoff -and $goodDates -ge 7
        if (-not $prune -and $goodDates -ge 7) { continue }
        foreach ($entry in $byDate[$day]) {
            # Current entries were already verified while holding the same lock.
            $knownGood = $VerifiedManifest.ContainsKey($day) -and $VerifiedManifest[$day].Hash -ceq $entry.Digest
            if (-not $knownGood -and (Get-FileHash -LiteralPath $entry.File.FullName).Hash -ne $entry.Digest) {
                Write-Warning "Retaining damaged archive $($entry.File.Name)."
                continue
            }
            if ($prune) {
                [IO.File]::Delete($entry.File.FullName)
                Write-Output "Expired backup $($entry.File.Name)."
            } else {
                $goodDates++
                break
            }
        }
    }
}

function Sync-Collection([string]$targetDir, [string]$commandPrefix) {
    $lock = [IO.File]::Open((Join-Path $targetDir '.asmblog-pull.lock'), 'OpenOrCreate', 'Write', 'None')
    try {
        $rawList = Invoke-BackupSsh ($commandPrefix + 'list') $null 0
        $items = @{}
        foreach ($line in (($rawList -replace '\r?\n\z', '') -split '\r?\n')) {
            if ($line -cnotmatch '\A([0-9]{8}) ([a-f0-9]{64}) ([1-9][0-9]*)\z') {
                throw 'Backup manifest is empty or contains an invalid entry.'
            }
            $day = $Matches[1]
            $hash = $Matches[2]
            $sizeText = $Matches[3]
            $null = [datetime]::ParseExact($day, 'yyyyMMdd', [Globalization.CultureInfo]::InvariantCulture)
            if ($items.ContainsKey($day)) { throw "Duplicate date $day in backup manifest." }
            $items[$day] = @{ Size = [long]::Parse($sizeText, [Globalization.CultureInfo]::InvariantCulture); Hash = $hash }
        }

        $failures = @()
        foreach ($day in ($items.Keys | Sort-Object)) {
            $item = $items[$day]
            $final = Join-Path $targetDir ("asmblog-$day-" + $item.Hash + '.tar.gz.cms')
            $partial = Join-Path $targetDir ('.' + [guid]::NewGuid().ToString('N') + '.partial')
            try {
                if (Test-Archive $final $item.Size $item.Hash) { continue }
                $stream = [IO.File]::Open($partial, 'CreateNew', 'Write', 'None')
                try {
                    Invoke-BackupSsh ("${commandPrefix}get $day") $stream $item.Size
                    $stream.Flush($true)
                } finally {
                    $stream.Dispose()
                }
                if (-not (Test-Archive $partial $item.Size $item.Hash)) { throw 'SHA-256 verification failed.' }
                if ([IO.File]::Exists($final)) {
                    # Retain the old, mismatching copy for diagnosis.
                    [IO.File]::Replace($partial, $final, ($final + '.damaged-' + [guid]::NewGuid().ToString('N')))
                } else {
                    [IO.File]::Move($partial, $final)
                }
                Write-Output "Verified and stored backup $day."
            } catch {
                $failures += "$day $($_.Exception.Message)"
            } finally {
                [IO.File]::Delete($partial)
            }
        }
        if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
        Remove-ExpiredBackups $targetDir $items
    } finally {
        $lock.Dispose()
    }
}

$collectionErrors = @()
try { Sync-Collection $targetDir '' }
catch { $collectionErrors += "Site backup: $($_.Exception.Message)" }
try {
    $securityDir = [IO.Directory]::CreateDirectory((Join-Path $targetDir 'security')).FullName
    Sync-Collection $securityDir 'security-'
} catch { $collectionErrors += "Permanent ban backup: $($_.Exception.Message)" }
if ($collectionErrors.Count) { throw ($collectionErrors -join [Environment]::NewLine) }
