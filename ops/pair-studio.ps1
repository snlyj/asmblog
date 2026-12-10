#requires -Version 5.1
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security,System.Windows.Forms,System.Drawing
$directory = Join-Path $env:LOCALAPPDATA 'AsmBlog\StudioRecovery'
$enrollment = Join-Path $directory 'pairing.dpapi'
if (-not [IO.File]::Exists($enrollment)) { throw 'No pending Studio enrollment for this Windows account.' }
$packet = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($enrollment),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
$material = [Text.Encoding]::UTF8.GetString($packet) | ConvertFrom-Json
[Array]::Clear($packet,0,$packet.Length)
$key = [Convert]::FromBase64String($material.key)
$imageBytes = [Convert]::FromBase64String($material.png)
$stream = [IO.MemoryStream]::new($imageBytes)
$image = [Drawing.Image]::FromStream($stream)
function Get-PairCode([long]$Counter) {
    $bytes = [BitConverter]::GetBytes($Counter)
    if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($bytes) }
    $hmac = [Security.Cryptography.HMACSHA1]::new($key)
    try { $hash=$hmac.ComputeHash($bytes) } finally { $hmac.Dispose() }
    $i = $hash[19] -band 15
    $number = (([int]$hash[$i] -band 127) * 16777216) + ([int]$hash[$i+1] * 65536) + ([int]$hash[$i+2] * 256) + $hash[$i+3]
    return ($number % 1000000).ToString('D6')
}
$form = [Windows.Forms.Form]::new()
$form.Text = 'AsmBlog 作者后台配对'
$form.AutoScaleMode = 'Dpi'
$form.ClientSize = [Drawing.Size]::new(420,465)
$form.StartPosition = 'CenterScreen'
$panel=[Windows.Forms.FlowLayoutPanel]::new()
$panel.Dock='Fill'; $panel.Padding=[Windows.Forms.Padding]::new(16); $panel.FlowDirection='TopDown'; $panel.WrapContents=$false
$instruction=[Windows.Forms.Label]::new(); $instruction.AutoSize=$true; $instruction.Text='用手机验证器扫码，再输入手机显示的 6 位动态码。'
$pic=[Windows.Forms.PictureBox]::new(); $pic.Size=[Drawing.Size]::new(285,285); $pic.SizeMode='Zoom'; $pic.Image=$image
$manual=[Windows.Forms.Label]::new(); $manual.AutoSize=$true; $manual.Text='手动添加：'+$material.base32
$box=[Windows.Forms.TextBox]::new(); $box.MaxLength=6
$button=[Windows.Forms.Button]::new(); $button.AutoSize=$true; $button.Text='确认配对'
$feedback=[Windows.Forms.Label]::new(); $feedback.AutoSize=$true
$button.Add_Click({
    $counter=[long][Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()/30)
    if ($box.Text -cmatch '^[0-9]{6}$' -and @(($counter-1)..($counter+1) | ForEach-Object {Get-PairCode $_}) -ccontains $box.Text) {
        [IO.File]::WriteAllText((Join-Path $directory 'paired.txt'),[DateTime]::UtcNow.ToString('o'))
        [IO.File]::Delete($enrollment)
        [Windows.Forms.MessageBox]::Show('手机验证器已配对。以后每次登录时输入当前动态码。','AsmBlog') | Out-Null
        $form.Close()
    } else { $feedback.Text='动态码不匹配，请检查手机时间并重试。'; $box.SelectAll() }
})
$panel.Controls.AddRange(@($instruction,$pic,$manual,$box,$button,$feedback))
$form.Controls.Add($panel); $form.AcceptButton=$button
try { [void]$form.ShowDialog() } finally {
    $form.Dispose(); $image.Dispose(); $stream.Dispose()
    [Array]::Clear($key,0,$key.Length); [Array]::Clear($imageBytes,0,$imageBytes.Length)
}
