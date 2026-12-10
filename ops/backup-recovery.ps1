#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Verify')]
param(
    [Parameter(Mandatory,ParameterSetName='Init')][switch]$Initialize,
    [Parameter(Mandatory,ParameterSetName='Verify')][string]$VerifyArchive,
    [Parameter(ParameterSetName='Verify')][string]$RestoreDirectory,
    [string]$KeyDirectory = (Join-Path $env:LOCALAPPDATA 'AsmBlog\BackupRecovery'),
    [string]$OpenSSL = (Join-Path $env:ProgramFiles 'Git\usr\bin\openssl.exe')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$secretPath = Join-Path $KeyDirectory 'recovery.dpapi'
$keyPath = Join-Path $KeyDirectory 'encrypted-key.pem'
$certPath = Join-Path $KeyDirectory 'recipient.pem'
function Invoke-Crypto([string[]]$Options,[byte[]]$InputBytes,[IO.Stream]$OutputStream) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $OpenSSL
    if ($Options | Where-Object { $_ -match '["\r\n]' }) { throw 'Invalid path or option.' }
    $psi.Arguments = ($Options | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $errors = $proc.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        $output = $proc.StandardOutput.BaseStream.CopyToAsync($OutputStream)
        if ($InputBytes) { $proc.StandardInput.BaseStream.Write($InputBytes,0,$InputBytes.Length) }
        $proc.StandardInput.Close()
        $output.GetAwaiter().GetResult() | Out-Null
        $errors.GetAwaiter().GetResult() | Out-Null
        $proc.WaitForExit()
        if ($proc.ExitCode -ne 0) { throw 'OpenSSL operation failed.' }
    } finally { $proc.Dispose() }
}
function Protect-Directory([string]$Directory) {
    [IO.Directory]::CreateDirectory($Directory) | Out-Null
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    Set-Acl -LiteralPath $Directory -AclObject $acl
}
if ($Initialize) {
    Protect-Directory $KeyDirectory
    if ([IO.File]::Exists($secretPath) -or [IO.File]::Exists($certPath) -or [IO.File]::Exists($keyPath)) { throw 'A recovery key or certificate already exists.' }
    $entropy=New-Object byte[] 32
    $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($entropy)
    $rng.Dispose()
    $key=[Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String($entropy)+[char]10)
    [Array]::Clear($entropy,0,$entropy.Length)
    $temp = Join-Path $KeyDirectory ([guid]::NewGuid().ToString('N')+'.pem')
    $tempKey = $temp + '.key'
    try {
        Invoke-Crypto @('genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:3072','-aes-256-cbc','-pass','stdin','-out',$tempKey) $key ([IO.Stream]::Null)
        Invoke-Crypto @('req','-new','-x509','-sha256','-days','3650','-key',$tempKey,'-passin','stdin','-subj','/CN=AsmBlog Offsite Recovery','-out',$temp) $key ([IO.Stream]::Null)
        $encrypted = [Security.Cryptography.ProtectedData]::Protect($key,$null,$scope)
        [IO.File]::WriteAllBytes($secretPath,$encrypted)
        [IO.File]::Move($tempKey,$keyPath)
        [IO.File]::Move($temp,$certPath)
    } finally {
        if ($key) { [Array]::Clear($key,0,$key.Length) }
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
        if ([IO.File]::Exists($tempKey)) { [IO.File]::Delete($tempKey) }
    }
    Write-Output 'Recovery key protected for the current Windows user. Only recipient.pem is published.'
} else {
    $archive = (Get-Item -LiteralPath $VerifyArchive).FullName
    $key = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($secretPath),$null,$scope)
    $stream = [IO.Stream]::Null
    try {
        if ($RestoreDirectory) {
            $target = [IO.Path]::GetFullPath($RestoreDirectory)
            if (Test-Path -LiteralPath $target) { throw 'Choose a new recovery directory.' }
            Protect-Directory $target
            $temporary = Join-Path $target 'unverified.tmp'
            $stream = [IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        }
        Invoke-Crypto @('cms','-decrypt','-binary','-inform','DER','-in',$archive,'-recip',$certPath,'-inkey',$keyPath,'-passin','stdin') $key $stream
        if ($RestoreDirectory) {
            $stream.Dispose()
            [IO.File]::Move($temporary,(Join-Path $target 'recovered.tar.gz'))
        }
        Write-Output 'CMS recovery and authentication succeeded.'
    } finally {
        if ($RestoreDirectory -and $stream -ne [IO.Stream]::Null) { $stream.Dispose() }
        if ($temporary -and [IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
        [Array]::Clear($key,0,$key.Length)
    }
}
