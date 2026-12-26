<?php

declare(strict_types=1);

// Runs only in a disposable container with EmptyDir-style application storage.
$check = static function (bool $condition, string $detail = ''): void {
    if (!$condition) {
        throw new RuntimeException('Assembly retry fixture failed' . ($detail === '' ? '' : ":\n" . $detail));
    }
};
$package = static function (string $archive, string ...$extra) use ($check): string {
    $zip = new ZipArchive();
    $check($zip->open($archive, ZipArchive::CREATE | ZipArchive::OVERWRITE) === true);
    foreach (['src/XF.php', 'src/XF/App.php', 'index.php', 'cmd.php', ...$extra] as $path) {
        $check($zip->addFromString($path, 'local fixture'));
    }
    $check($zip->close());
    $sha = hash_file('sha256', $archive);
    if ($sha === false) {
        throw new RuntimeException('Cannot read the assembly fixture archive');
    }
    return $sha;
};
$sha = $package('/tmp/assembly.zip', 'data/.htaccess');
$upgradeSha = $package('/tmp/upgrade.zip');
/** @return array{int, string} */
$run = static function (string $archive, string $sha): array {
    $process = proc_open(['php', '/opt/storm-forum/runtime/assemble.php', $archive, $sha], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($process)) {
        throw new RuntimeException('Cannot start assembly fixture');
    }
    fclose($pipes[0]);
    $output = stream_get_contents($pipes[1]) . stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    return [proc_close($process), $output];
};
$assemble = static function () use ($check, $run, $sha): void {
    [$status, $output] = $run('/tmp/assembly.zip', $sha);
    $check($status === 0, $output);
};
[$status, $output] = $run('/tmp/missing-bundle.zip', $sha);
$check($status !== 0 && str_contains($output, 'Cannot read private bundle: /tmp/missing-bundle.zip'), $output);
$assemble();
$check(hash_file('sha256', '/app/forum/favicon.ico') === hash_file('sha256', '/opt/storm-theme/assets/brand/favicon.ico'));
$check(hash_file('sha256', '/app/forum/apple-touch-icon.png') === hash_file('sha256', '/opt/storm-theme/assets/brand/icon-180.png'));
file_put_contents('/var/lib/storm-forum/data/attachment.txt', 'preserve attachment');
file_put_contents('/var/lib/storm-forum/internal_data/private.txt', 'preserve private file');
$assemble();
// Simulate interruption after the symlink was created but before the marker.
unlink('/app/forum/.storm-assembly');
file_put_contents('/app/forum/partial.txt', 'incomplete');
$assemble();
$check(!file_exists('/app/forum/partial.txt'));
$check(is_link('/app/forum/data'));
$check(file_get_contents('/var/lib/storm-forum/data/attachment.txt') === 'preserve attachment');
$check(file_get_contents('/var/lib/storm-forum/internal_data/private.txt') === 'preserve private file');
// XenForo's upgrade package has no data/ directory (INC-258).
[$status, $output] = $run('/tmp/upgrade.zip', $upgradeSha);
$check($status === 0, $output);
$check(file_get_contents('/app/forum/.storm-assembly') === $upgradeSha . "\n");
$check(is_link('/app/forum/data') && readlink('/app/forum/data') === '/var/lib/storm-forum/data');
$check(file_get_contents('/var/lib/storm-forum/data/attachment.txt') === 'preserve attachment');
echo "Assembly repeat and interrupted retry preserved persistent files.\n";
