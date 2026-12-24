using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

# In-memory lab issuers. Only public roots and temporary leaf material
# travel to the disposable test client over stdin. Never install a root.
function New-McpTestIdentities {
    $now = [DateTimeOffset]::UtcNow
    $resources = [Collections.Generic.List[IDisposable]]::new()
    function New-LabKey([switch]$P256) {
        $curve = if ($P256) { [ECCurve+NamedCurves]::nistP256 } else { [ECCurve+NamedCurves]::nistP384 }
        $key = [ECDsa]::Create($curve)
        $resources.Add($key)
        return $key
    }
    function New-LabRoot([string]$name) {
        $req = [CertificateRequest]::new("CN=$name", (New-LabKey), [HashAlgorithmName]::SHA384)
        $req.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true,$true,0,$true))
        $req.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::KeyCertSign,$true))
        $root = $req.CreateSelfSigned($now.AddDays(-1),$now.AddDays(1))
        $resources.Add($root)
        return $root
    }
    function New-LabLeaf($issuer, [string]$role = 'client', [int]$from = -60, [int]$until = 1800,
                         $key = (New-LabKey), [string]$dnsName = 'mcp.example.com', [switch]$ipOnly) {
        $req = [CertificateRequest]::new('CN=lab.example.com', $key, [HashAlgorithmName]::SHA384)
        $req.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false,$false,0,$true))
        $req.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::DigitalSignature,$true))
        $oids = [OidCollection]::new()
        $purpose = if ($role -eq 'server') { '1.3.6.1.5.5.7.3.1' } else { '1.3.6.1.5.5.7.3.2' }
        [void]$oids.Add([Oid]::new($purpose))
        $req.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($oids,$true))
        if ($role -eq 'server') {
            $san = [SubjectAlternativeNameBuilder]::new()
            if ($ipOnly) { $san.AddIpAddress([Net.IPAddress]::Parse('192.0.2.1')) }
            else { $san.AddDnsName($dnsName) }
            $req.CertificateExtensions.Add($san.Build())
        }
        $leaf = $req.Create($issuer, $now.AddSeconds($from), $now.AddSeconds($until),
            [RandomNumberGenerator]::GetBytes(16))
        $resources.Add($leaf)
        return @{ cert = $leaf.ExportCertificatePem(); key = $key.ExportPkcs8PrivateKeyPem() }
    }
    try {
        $servers = New-LabRoot 'test-server-root'
        $clients = New-LabRoot 'test-client-root'
        $alternate = New-LabRoot 'test-alternate-root'
        $shared = New-LabKey
        return @{
            serverCa = $servers.ExportCertificatePem()
            clientCa = $clients.ExportCertificatePem()
            alternateCa = $alternate.ExportCertificatePem()
            server = New-LabLeaf $servers server
            rotated = New-LabLeaf $servers server
            a = New-LabLeaf $clients -key $shared
            sameKey = New-LabLeaf $clients -key $shared
            tlsFixture = New-LabLeaf $clients -key (New-LabKey -P256)
            b = New-LabLeaf $clients
            unregistered = New-LabLeaf $clients
            other = New-LabLeaf $alternate
            wrongPurpose = New-LabLeaf $clients server
            expired = New-LabLeaf $clients -from -3600 -until -120
            future = New-LabLeaf $clients -from 900
            short = New-LabLeaf $clients -until 40
            burst = New-LabLeaf $clients
            race = New-LabLeaf $clients
            archive = New-LabLeaf $clients
            revoke = New-LabLeaf $clients
            expiredGrant = New-LabLeaf $clients
            shortGrant = New-LabLeaf $clients
            rustOne = New-LabLeaf $clients
            rustEight = New-LabLeaf $clients
            rustMany = New-LabLeaf $clients
            wrongName = New-LabLeaf $servers server -dnsName 'other.example.com'
            wrongIp = New-LabLeaf $servers server -ipOnly
        }
    } finally {
        foreach ($resource in $resources) { $resource.Dispose() }
    }
}
