<?php

declare(strict_types=1);

// Test-only filesystem boundary: run the real command against a revised corpus
// while keeping the source corpus and read-only fixture mount untouched. The
// command reads through RequiredFile, so the function belongs to its namespace.
// PHPStan would read a declared function there as the add-on's own, so it is
// written out.
$boundary = tempnam('/tmp', 'storm-history-');
if ($boundary === false || file_put_contents($boundary, <<<'PHP'
    <?php
    namespace Storm\Forum\Service;
    function file_get_contents(string $filename): string|false
    {
        if ($filename === '/opt/storm-forum/config/history.json' && isset($GLOBALS['stormFixtureHistory'])) {
            return json_encode($GLOBALS['stormFixtureHistory'], JSON_THROW_ON_ERROR);
        }
        return \file_get_contents($filename);
    }
    PHP) === false) {
    throw new \RuntimeException('Cannot write the filesystem boundary');
}
require $boundary;
unlink($boundary);
