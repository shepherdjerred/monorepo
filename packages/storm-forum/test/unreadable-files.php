<?php

declare(strict_types=1);

// A file the forum needs cannot be read, holds no JSON or holds the wrong JSON.
// Each failure must name the path. An unset season must say what is unset.
// Needs no licensed XenForo.

use Storm\Forum\Cli\Command\History;
use Storm\Forum\Listener;
use Storm\Forum\Pub\Controller\Theme;
use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\MinecraftStatus;
use Storm\Forum\Service\RequiredFile;
use Storm\Forum\Service\ThemeCatalog;
use Storm\Forum\Service\UserMerge;
use StormForumFixture\World;

require __DIR__ . '/fixtures/missing-records-xf.php';
foreach (['Service/ErrorBoundary', 'Service/ThemeCatalog', 'Service/MinecraftStatus', 'Service/UserMerge', 'Pub/Controller/Theme', 'Listener'] as $file) {
    require_once dirname(__DIR__) . "/addon/Storm/Forum/{$file}.php";
}
require dirname(__DIR__) . '/runtime/recovery-step-verify.php';
// XenForo turns warnings into exceptions, so a read must report its own failure.
set_error_handler(static function (int $level, string $message, string $file, int $line): never {
    throw new ErrorException($message, 0, $level, $file, $line);
});
ErrorBoundary::setSpoolPathForTesting('/tmp/storm-unreadable-files.ndjson');

$failures = [];
$fails = static function (string $case, string $expected, callable $action) use (&$failures): void {
    $actual = 'no failure';
    try {
        $action();
    } catch (Throwable $error) {
        $actual = get_class($error) . ': ' . $error->getMessage();
    }
    if (!str_starts_with($actual, 'RuntimeException: ') || !str_contains($actual, $expected)) {
        $failures[] = "{$case}\n  expected: {$expected}\n  actual:   {$actual}";
    }
};
$write = static function (string $contents): string {
    $path = tempnam('/tmp', 'storm-json-');
    if ($path === false || file_put_contents($path, $contents) === false) {
        throw new LogicException('Cannot write a fixture file');
    }
    return $path;
};
$missing = '/tmp/storm-no-such-file.json';
$malformed = $write('{"version":');
$scalar = $write('"text"');
$empty = $write('{}');
/** @var callable(string=, string=): array<mixed> $manifest */
$manifest = require dirname(__DIR__) . '/runtime/manifest.php';

foreach ([
    'missing' => [$missing, "Cannot read {$missing}: "],
    'a directory' => ['/tmp', 'Cannot read /tmp: '],
    'malformed' => [$malformed, "Malformed JSON in {$malformed}: Syntax error"],
    'a string' => [$scalar, "Unexpected JSON in {$scalar}: expected an object or list, got string"],
] as $state => [$path, $expected]) {
    $fails("Product manifest, {$state}", $expected, static fn() => $manifest($path));
    $fails("Dependency policy, {$state}", $expected, static fn() => $manifest(dirname(__DIR__) . '/config/forum.json', $path));
}
$fails('Product manifest, empty object', "Invalid or duplicated licensed dependency policy in {$empty} or ", static fn() => $manifest($empty));

$fails('Minecraft cache, malformed', "Malformed JSON in {$malformed}: ", static fn() => MinecraftStatus::read($malformed));
$fails('Minecraft cache, a string', "Invalid Minecraft status cache: {$scalar}", static fn() => MinecraftStatus::read($scalar));
if ((MinecraftStatus::read($missing)['state'] ?? null) !== 'unavailable') {
    $failures[] = 'A missing Minecraft cache is no longer reported as unavailable';
}

// Fixed paths, each pointed at a broken file.
$redirected = static function (string $path, string $source, callable $action): callable {
    return static function () use ($path, $source, $action): void {
        $GLOBALS['stormFixtureFiles'] = [$path => $source];
        try {
            $action();
        } finally {
            unset($GLOBALS['stormFixtureFiles']);
        }
    };
};
$merge = static function (): void {
    World::reset(['stormForumHistoricalUsers' => [1 => ['userId' => 5]], 'stormForumHistory' => []]);
    World::add('XF:User', 5, ['user_id' => 5]);
    World::add('XF:User', 1, ['user_id' => 1, 'user_state' => 'valid', 'email' => 'owner@example.com']);
    $source = XF::app()->em()->find('XF:User', 5);
    $target = XF::app()->em()->find('XF:User', 1);
    if ($source === null || $target === null) {
        throw new LogicException('The merge fixture has no accounts');
    }
    $merger = new UserMerge(XF::app());
    $merger->setSource($source);
    $merger->setTarget($target);
    $merger->merge();
};
foreach ([
    'Theme catalog' => ['/opt/storm-theme/catalog.json', static fn() => ThemeCatalog::load(), "Invalid Storm theme catalog in /opt/storm-theme/catalog.json"],
    'Minecraft state contract' => ['/opt/storm-forum/config/minecraft-status-states.json', static fn() => MinecraftStatus::read($missing), 'Invalid Minecraft state contract in /opt/storm-forum/config/minecraft-status-states.json'],
    'History corpus at account merge' => ['/opt/storm-forum/config/history.json', $merge, 'Unexpected JSON in /opt/storm-forum/config/history.json: it needs version, users, attachments and threads'],
] as $name => [$path, $action, $wrong]) {
    $fails("{$name}, unreadable", "Cannot read {$path}: ", $redirected($path, $missing, $action));
    $fails("{$name}, malformed", "Malformed JSON in {$path}: ", $redirected($path, $malformed, $action));
    $fails("{$name}, wrong shape", $wrong, $redirected($path, $empty, $action));
}
$revision = '/opt/storm-theme/assets/brand/revision.txt';
$fails('Artwork revision, unreadable', "Cannot read {$revision}: ", $redirected($revision, $missing, static fn() => ThemeCatalog::brandRevision()));
$fails('Artwork revision, invalid', "Invalid Storm artwork revision in {$revision}", $redirected($revision, $scalar, static fn() => ThemeCatalog::brandRevision()));

$fails('Recovery step verification', 'Cannot read /opt/storm-forum/config/no-such-config.json: ', static fn() => stormRecoveryRead('no-such-config'));
$fails('File digest, missing', "Cannot read {$missing}: ", static fn() => RequiredFile::sha256($missing));
$fails('File digest, a directory', 'Cannot read /tmp: ', static fn() => RequiredFile::sha256('/tmp'));

require_once dirname(__DIR__) . '/addon/Storm/Forum/Cli/Command/History.php';
$avatar = '/opt/storm-forum/assets/history/avatar-999999999.png';
$fails('Historical avatar digest', "Cannot read {$avatar}: ", static fn() => new ReflectionMethod(History::class, 'profileHash')->invoke(null, ['avatar' => basename($avatar)]));

$unset = 'The forum season is unset: the registry has no stormForumSeason.';
$fails('Public page, unset season', $unset, static function (): void {
    World::reset([]);
    $app = XF::app();
    if (!$app instanceof XF\Pub\App) {
        throw new LogicException('The fixture has no public application');
    }
    $params = [];
    Listener::publicPage($app, $params);
});
$fails('Theme endpoint, unset season', $unset, static function (): void {
    World::reset([]);
    new Theme()->actionIndex();
});
$fails('Share card, unset season', $unset, static function (): void {
    World::reset([]);
    World::add('XF:Thread', 420, ['title' => 'Topic', 'Forum' => World::add('XF:Forum', 10, ['title' => 'News'])]);
    World::$input = ['thread' => '420'];
    new Theme()->actionCard();
});

if ($failures !== []) {
    throw new RuntimeException(count($failures) . " cases failed:\n" . implode("\n", $failures));
}
echo "Unreadable, malformed and misshapen files are named by path; an unset season is named.\n";
