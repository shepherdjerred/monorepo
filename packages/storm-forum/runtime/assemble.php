<?php

declare(strict_types=1);

// Init-only. The private release archive never enters an image layer.
if ($argc !== 3 || !preg_match('/^[a-f0-9]{64}$/', $argv[2])) {
    throw new RuntimeException('Usage: assemble.php <private-archive.zip> <sha256>');
}
$digest = hash_file('sha256', $argv[1]);
if ($digest === false) {
    throw new RuntimeException('Cannot read private bundle: ' . $argv[1]);
}
if (!hash_equals($argv[2], $digest)) {
    throw new RuntimeException('Private bundle checksum mismatch');
}
$zip = new ZipArchive();
if ($zip->open($argv[1]) !== true) {
    throw new RuntimeException('Invalid private archive');
}
// Validate the entire archive before writing a file. Refuse traversal, links, duplicates.
$paths = [];
for ($i = 0; $i < $zip->numFiles; $i++) {
    $name = $zip->getNameIndex($i);
    if ($name === false || !$zip->getExternalAttributesIndex($i, $opsys, $attributes)) {
        throw new RuntimeException("Unreadable private archive entry: {$i}");
    }
    if ($name === '' || str_contains($name, '\\') || str_starts_with($name, '/') || preg_match('#(^|/)\.\.?(/|$)#', $name) || str_contains($name, ':') || (($attributes >> 16) & 0170000) === 0120000 || isset($paths[$name])) {
        throw new RuntimeException('Unsafe private archive entry');
    }
    $paths[$name] = true;
}
foreach (['src/XF.php', 'src/XF/App.php', 'index.php', 'cmd.php'] as $required) {
    if (!isset($paths[$required])) {
        throw new RuntimeException("Incomplete XenForo bundle: {$required}");
    }
}
$marker = '/app/forum/.storm-assembly';
$assembled = is_file($marker) ? file_get_contents($marker) : false;
if ($assembled !== false && hash_equals($argv[2], trim($assembled))) {
    foreach (['src/XF.php', 'src/XF/App.php', 'src/config.php', 'src/addons/Storm/Forum/addon.json', 'index.php', 'cmd.php'] as $required) {
        if (!is_file('/app/forum/' . $required)) {
            throw new RuntimeException('Completed assembly is damaged');
        }
    }
    if (!is_link('/app/forum/data') || readlink('/app/forum/data') !== '/var/lib/storm-forum/data') {
        throw new RuntimeException('Attachment storage link is damaged');
    }
    $zip->close();
    echo "Private application already assembled.\n";
    exit(0);
}
// Only clean the application EmptyDir. Check links before directories so retries
// never follow the data symlink into persistent attachment storage.
$remove = static function (string $target) use (&$remove): void {
    if (is_link($target) || !is_dir($target)) {
        if (!unlink($target)) {
            throw new RuntimeException('Cannot remove partial application file');
        }
        return;
    }
    foreach (new DirectoryIterator($target) as $file) {
        if (!$file->isDot()) {
            $remove($file->getPathname());
        }
    }
    if (!rmdir($target)) {
        throw new RuntimeException('Cannot remove partial application directory');
    }
};
foreach (new DirectoryIterator('/app/forum') as $file) {
    if (!$file->isDot()) {
        $remove($file->getPathname());
    }
}
if (!$zip->extractTo('/app/forum')) {
    throw new RuntimeException('Private archive extraction failed');
}
$zip->close();
$copy = static function (string $source, string $target) use (&$copy): void {
    if (is_dir($source)) {
        if (!is_dir($target) && !mkdir($target, 0755, true)) {
            throw new RuntimeException('Cannot create application directory');
        }
        foreach (new DirectoryIterator($source) as $file) {
            if (!$file->isDot()) {
                $copy($file->getPathname(), $target . '/' . $file->getFilename());
            }
        }
    } elseif (!copy($source, $target)) {
        throw new RuntimeException('Cannot copy owned application file');
    }
};
$copy('/opt/storm-forum/addon/Storm', '/app/forum/src/addons/Storm');
$copy('/opt/storm-theme/assets', '/app/forum/styles/storm');
$copy('/opt/storm-theme/assets/brand/favicon.ico', '/app/forum/favicon.ico');
$copy('/opt/storm-theme/assets/brand/icon-180.png', '/app/forum/apple-touch-icon.png');
$copy('/opt/storm-forum/assets/gameplay', '/app/forum/styles/storm/gameplay');
$copy('/opt/storm-theme/dist/browser.js', '/app/forum/styles/storm/browser.js');
$copy('/opt/storm-forum/dist/minecraft.js', '/app/forum/styles/storm/minecraft.js');
$copy('/opt/storm-forum/assets/analytics.js', '/app/forum/styles/storm/analytics.js');
$copy('/opt/storm-forum/dist/keyboard.js', '/app/forum/styles/storm/keyboard.js');
$copy('/opt/storm-forum/dist/errors.js', '/app/forum/styles/storm/errors.js');
$copy('/opt/storm-forum/assets/pinterest.js', '/app/forum/styles/storm/pinterest.js');
$copy('/opt/storm-forum/runtime/config.php', '/app/forum/src/config.php');
foreach (['data', 'internal_data'] as $directory) {
    $target = '/var/lib/storm-forum/' . $directory;
    if (!is_dir($target) && !mkdir($target, 0750, true)) {
        throw new RuntimeException('Cannot initialize writable storage');
    }
}
// XenForo's full package ships placeholders in data/, and its upgrade package omits
// the directory. Copy any placeholders before the storage link replaces it.
if (is_dir('/app/forum/data')) {
    $copy('/app/forum/data', '/var/lib/storm-forum/data');
    $remove('/app/forum/data');
}
if (!symlink('/var/lib/storm-forum/data', '/app/forum/data')) {
    throw new RuntimeException('Cannot link attachment storage');
}
$copy('/opt/storm-forum/assets/history', '/var/lib/storm-forum/data/storm-history');
if (file_put_contents($marker . '.tmp', $argv[2] . "\n", LOCK_EX) === false || !rename($marker . '.tmp', $marker)) {
    throw new RuntimeException('Cannot commit assembly marker');
}
echo "Private application assembled.\n";
