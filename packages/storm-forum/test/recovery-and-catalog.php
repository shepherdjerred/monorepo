<?php

declare(strict_types=1);

// Tests for:
// 1. Deleted/malformed recovery forum handling in Listener::publicPage().
// 2. Clear, actionable validation errors for deeper malformed shapes in
//    ThemeCatalog::load() (never raw PHP undefined-key warnings or TypeErrors).
// Needs no licensed XenForo.

use Storm\Forum\Listener;
use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\ThemeCatalog;
use StormForumFixture\World;

require __DIR__ . '/fixtures/missing-records-xf.php';
foreach (['Service/ErrorBoundary', 'Service/HistoryRecords', 'Service/ThemeCatalog', 'Listener'] as $file) {
    require_once dirname(__DIR__) . "/addon/Storm/Forum/{$file}.php";
}
set_error_handler(static function (int $level, string $message, string $file, int $line): never {
    throw new ErrorException($message, 0, $level, $file, $line);
});
ErrorBoundary::setSpoolPathForTesting('/tmp/storm-recovery-and-catalog.ndjson');

$catalogSource = is_file('/opt/storm-theme/catalog.json')
    ? '/opt/storm-theme/catalog.json'
    : dirname(__DIR__, 2) . '/storm-theme/catalog.json';
$baseCatalogJson = file_get_contents($catalogSource);
if ($baseCatalogJson === false) {
    throw new LogicException("Cannot read canonical catalog fixture: {$catalogSource}");
}
$baseCatalog = json_decode($baseCatalogJson, true, 512, JSON_THROW_ON_ERROR);
if (!is_array($baseCatalog)) {
    throw new LogicException('Canonical catalog fixture is not an array');
}

$tempFiles = [];
$writeTemp = static function (string $contents) use (&$tempFiles): string {
    $path = tempnam('/tmp', 'storm-catalog-');
    if ($path === false || file_put_contents($path, $contents) === false) {
        throw new LogicException('Cannot write temp fixture');
    }
    $tempFiles[] = $path;
    return $path;
};

try {
    $revisionFile = $writeTemp("0123456789ab\n");
    if (!is_file('/opt/storm-theme/assets/effects.css')) {
        new ReflectionProperty(ThemeCatalog::class, 'cachedAssetsRevision')->setValue(null, '0123456789ab');
    }

    $failures = [];
    $assert = static function (bool $ok, string $message) use (&$failures): void {
        if (!$ok) {
            $failures[] = $message;
        }
    };
    $expectRuntimeError = static function (string $label, string $needle, callable $fn) use (&$failures): void {
        try {
            $fn();
        } catch (RuntimeException $error) {
            if (!str_contains($error->getMessage(), $needle)) {
                $failures[] = "{$label}: expected message containing \"{$needle}\", got \"{$error->getMessage()}\"";
            }
            return;
        } catch (Throwable $other) {
            $failures[] = "{$label}: expected RuntimeException, got " . get_class($other) . ": {$other->getMessage()}";
            return;
        }
        $failures[] = "{$label}: expected RuntimeException containing \"{$needle}\", but succeeded";
    };

    // 1. Recovery forum lookup in Listener::publicPage()
    $GLOBALS['stormFixtureFiles'] = [
        '/opt/storm-theme/catalog.json' => $catalogSource,
        '/opt/storm-theme/assets/brand/revision.txt' => $revisionFile,
    ];
    $app = XF::app();
    if (!$app instanceof XF\Pub\App) {
        throw new LogicException('The fixture has no public application');
    }

    // Recovery forum exists: populates entity and builds a valid forum URL.
    foreach ([10, '10'] as $id) {
        World::reset(['stormForumSeason' => 'normal', 'stormForumMap' => ['node:recovery' => $id]]);
        $forum = World::add('XF:Forum', 10);
        $params = [];
        Listener::publicPage($app, $params);
        $recovery = $params['stormRecoveryForum'] ?? null;
        $assert($recovery === $forum, 'Existing recovery forum was not passed to public page params');
        if ($recovery instanceof StormForumFixture\Entity) {
            $url = $app->router('public')->buildLink('forums', $recovery);
            $assert($url === 'https://forum.test/forums/10', "Unexpected recovery forum URL: {$url}");
        }
    }

    // Recovery forum deleted: does not throw and passes null so template hides the link.
    foreach ([10, '10', 'not-an-id', 0] as $id) {
        World::reset(['stormForumSeason' => 'normal', 'stormForumMap' => ['node:recovery' => $id]]);
        $params = [];
        Listener::publicPage($app, $params);
        $assert(array_key_exists('stormRecoveryForum', $params) && $params['stormRecoveryForum'] === null, 'Deleted or malformed recovery forum did not resolve to null');
    }

    // Recovery forum unconfigured: fails loudly.
    foreach ([null, []] as $map) {
        $expectRuntimeError('Public page without configured recovery forum', 'Configure account recovery before serving requests', static function () use ($app, $map): void {
            World::reset(['stormForumSeason' => 'normal', 'stormForumMap' => $map]);
            $params = [];
            Listener::publicPage($app, $params);
        });
    }

    // 2. Deeper theme catalog shape validation in ThemeCatalog::load()
    $loaded = ThemeCatalog::load();
    $assert(isset($loaded['themes']) && is_array($loaded['themes']) && count($loaded['themes']) >= 5, 'Valid theme catalog failed to load');

    /**
     * @param array<mixed> $data
     * @param list<int|string> $path
     * @return array<mixed>
     */
    $mutateAt = static function (array $data, array $path, bool $remove, mixed $value = null): array {
        $mutate = static function (array $node, array $keys, int $offset) use (&$mutate, $remove, $value): array {
            if (!array_key_exists($offset, $keys)) {
                return $node;
            }
            $key = $keys[$offset];
            if (!is_int($key) && !is_string($key)) {
                throw new LogicException('Fixture path key must be int or string');
            }
            if (!array_key_exists($offset + 1, $keys)) {
                if ($remove) {
                    unset($node[$key]);
                } else {
                    $node[$key] = $value;
                }
                return $node;
            }
            $child = $node[$key] ?? null;
            if (!is_array($child)) {
                throw new LogicException("Fixture path segment {$key} is not an array");
            }
            $node[$key] = $mutate($child, $keys, $offset + 1);
            return $node;
        };
        return $mutate($data, $path, 0);
    };

    $cases = [
        ['scenery is string', 'scenery must be an object, got string', ['scenery'], false, 'bad'],
        ['scenery entry is string', 'scenery.classic must be an object, got string', ['scenery', 'classic'], false, 'bad'],
        ['scenery desktop missing', 'scenery.classic.desktop must be a string, got missing', ['scenery', 'classic', 'desktop'], true, null],
        ['scenery mobile wrong type', 'scenery.classic.mobile must be a string, got int', ['scenery', 'classic', 'mobile'], false, 42],
        ['theme entry is scalar', 'themes[0] must be an object, got string', ['themes', 0], false, 'bad'],
        ['theme id missing', 'themes[0].id must be a string, got missing', ['themes', 0, 'id'], true, null],
        ['theme id wrong type', 'themes[0].id must be a string, got int', ['themes', 0, 'id'], false, 123],
        ['theme name missing', 'themes[normal].name must be a string, got missing', ['themes', 0, 'name'], true, null],
        ['theme scenery missing', 'themes[normal].scenery must be a string, got missing', ['themes', 0, 'scenery'], true, null],
        ['theme scenery unknown', "themes[normal].scenery references unknown scenery 'missing'", ['themes', 0, 'scenery'], false, 'missing'],
        ['theme decoration key missing', 'themes[normal].decoration must be a string or null, got missing', ['themes', 0, 'decoration'], true, null],
        ['theme decoration wrong type', 'themes[normal].decoration must be a string or null, got int', ['themes', 0, 'decoration'], false, 7],
        ['theme palettes missing', 'themes[normal].palettes must be an object, got missing', ['themes', 0, 'palettes'], true, null],
        ['theme palettes.light missing', 'themes[normal].palettes.light must be an object, got missing', ['themes', 0, 'palettes', 'light'], true, null],
        ['theme palettes.dark wrong type', 'themes[normal].palettes.dark must be an object, got string', ['themes', 0, 'palettes', 'dark'], false, 'not-a-palette'],
        ['theme palette missing key', 'themes[normal].palettes.light has invalid keys (missing [chromeBg])', ['themes', 0, 'palettes', 'light', 'chromeBg'], true, null],
        ['theme palette color wrong type', 'themes[normal].palettes.light.chromeBg must be a #rrggbb hex string, got int', ['themes', 0, 'palettes', 'light', 'chromeBg'], false, 123],
        ['theme logos missing', 'themes[normal].logos must be an object, got missing', ['themes', 0, 'logos'], true, null],
        ['theme logos.dark wrong type', 'themes[normal].logos.dark must be a string, got array', ['themes', 0, 'logos', 'dark'], false, ['bad']],
        ['theme contentLogos wrong type', 'themes[normal].contentLogos must be an object, got string', ['themes', 0, 'contentLogos'], false, 'bad'],
        ['theme contentLogos.light missing', 'themes[normal].contentLogos.light must be a string, got missing', ['themes', 0, 'contentLogos', 'light'], true, null],
        ['theme effect key missing', 'themes[normal].effect must be a supported holiday effect or null, got missing', ['themes', 0, 'effect'], true, null],
        ['theme window key missing', 'themes[normal].window must be a 2-element [start, end] list or null, got missing', ['themes', 0, 'window'], true, null],
        ['theme window wrong type', 'themes[normal].window must be a 2-element [start, end] list or null, got string', ['themes', 0, 'window'], false, '101-102'],
        ['theme window wrong length', 'themes[normal].window must be a 2-element [start, end] list or null, got array', ['themes', 0, 'window'], false, [101]],
        ['theme window associative map', 'themes[normal].window must be a 2-element [start, end] list or null, got array', ['themes', 0, 'window'], false, ['start' => 101, 'end' => 102]],
        ['theme window non-int bounds', 'themes[normal].window must be a valid [MMDD, MMDD] integer date range', ['themes', 0, 'window'], false, ['101', '102']],
    ];

    foreach ($cases as [$case, $expectedDetail, $path, $remove, $value]) {
        $mutated = $mutateAt($baseCatalog, $path, $remove, $value);
        $file = $writeTemp(json_encode($mutated, JSON_THROW_ON_ERROR));
        $GLOBALS['stormFixtureFiles'] = [
            '/opt/storm-theme/catalog.json' => $file,
            '/opt/storm-theme/assets/brand/revision.txt' => $revisionFile,
        ];
        $expectRuntimeError(
            "Theme catalog: {$case}",
            "Invalid Storm theme catalog in /opt/storm-theme/catalog.json: {$expectedDetail}",
            static fn() => ThemeCatalog::load(),
        );
    }

    if ($failures !== []) {
        throw new RuntimeException(count($failures) . " cases failed:\n" . implode("\n", $failures));
    }
    echo "Recovery forum handling and deeper theme catalog validation passed (33 assertions).\n";
} finally {
    unset($GLOBALS['stormFixtureFiles']);
    foreach ($tempFiles as $file) {
        if (is_file($file)) {
            unlink($file);
        }
    }
}
