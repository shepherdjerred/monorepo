# Pull an encrypted homelab recovery set onto Windows

Use the PowerShell pull command from this directory with a dedicated NTFS
volume and a read-only Backblaze credential. It can run under an ordinary
Windows account with write access to the drive.

1. Confirm that Windows sees the attached USB drive. Identify it by its
   capacity and label. Record its `UniqueId`, which remains useful when the
   drive letter changes.

   ```powershell
   Get-Volume | Select-Object FileSystemLabel, DriveLetter, FileSystem, Size, UniqueId
   ./Receive-HomelabRecoverySet.ps1 -Preflight -VolumeUniqueId $backupVolumeId
   ```

2. Configure an AWS CLI v2 profile with a Backblaze key limited to reading the
   exporter prefix. Use the workstation's credential broker and keep the key
   separate from the cluster. Obtain the manifest key, version ID and SHA-256
   through a trusted channel. The pull account needs no decryption key.
3. Run the pull with the exact coordinates from the exporter. Save the
   resulting path and verify a restore from the HDD with the remote archive
   disconnected.

   ```powershell
   ./Receive-HomelabRecoverySet.ps1 -VolumeUniqueId $backupVolumeId `
       -AwsProfile homelab-recovery-reader -Bucket $recoveryBucket `
       -ManifestKey $manifestKey -ManifestVersion $manifestVersionId `
       -ManifestSha256 $trustedManifestSha256
   ```

The command uses the volume GUID path throughout the operation. The Windows
system volume is rejected. Every object read uses an explicit version ID.
The directory under `HomelabBackups` named for the manifest SHA-256 appears
only after every shard passes size, SHA-256 and binary age header checks.
Running the same pull again verifies the published files without fetching
anything. An unsuccessful run may leave a `.partial-*` directory for operator
inspection. The command preserves previous recovery sets and failed stages.

## Export manifest contract

A producer publishes binary age-encrypted shards and a UTF-8 manifest to one
generation under `recovery-sets/<32 lowercase hex digits>/`. The manifest is
`manifest.json`, with a maximum size of 1 MiB. Each shard has an opaque
name of 32 lowercase hex digits followed by `.age`. Include the format
and restore metadata inside the encrypted payload.

```json
{
  "schemaVersion": 1,
  "objects": [
    {
      "key": "recovery-sets/11111111111111111111111111111111/22222222222222222222222222222222.age",
      "versionId": "4_zexample-version-id",
      "bytes": 1048576,
      "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    }
  ]
}
```

The version IDs identify specific stored versions. The positive integer
`bytes` and lowercase SHA-256 cover the complete ciphertext. Publish the
manifest after all required shards are available. The trusted manifest
SHA-256 covers the original UTF-8 bytes, including whitespace. The age
header checks the envelope format. Decrypt and restore a sample separately
to demonstrate recoverability.

## Run the offline fixture

Use PowerShell 7.4 or later on any operating system. The fixture creates
synthetic files in a unique subdirectory of `$testScratch` and exercises the
same validation and publication module as Windows.

```powershell
./Test-RecoverySet.ps1 -ScratchDirectory $testScratch
```
