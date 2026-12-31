<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(ErrorBoundary::class)) {
    require_once __DIR__ . '/ErrorBoundary.php';
}
if (!class_exists(RequiredFile::class)) {
    require_once __DIR__ . '/RequiredFile.php';
}

final class ThemeCatalog
{
    private static ?string $cachedAssetsRevision = null;

    public static function brandRevision(): string
    {
        return ErrorBoundary::run(__METHOD__, static function (): string {
            $path = '/opt/storm-theme/assets/brand/revision.txt';
            $revision = RequiredFile::contents($path);
            if (!preg_match('/^[a-f0-9]{12}\n$/D', $revision)) {
                throw new \RuntimeException("Invalid Storm artwork revision in {$path}");
            }
            return trim($revision);
        }, __FILE__, __LINE__);
    }

    public static function assetsRevision(): string
    {
        return ErrorBoundary::run(__METHOD__, static function (): string {
            if (self::$cachedAssetsRevision !== null) {
                return self::$cachedAssetsRevision;
            }
            $files = ['/opt/storm-theme/assets/effects.css', '/opt/storm-theme/dist/browser.js'];
            $context = hash_init('sha256');
            foreach ($files as $file) {
                if (!is_file($file)) {
                    throw new \RuntimeException('Missing Storm theme runtime asset: ' . $file);
                }
                hash_update_file($context, $file);
            }
            self::$cachedAssetsRevision = substr(hash_final($context), 0, 12);
            return self::$cachedAssetsRevision;
        }, __FILE__, __LINE__);
    }

    private const PALETTE_KEYS = [
        'chromeBg', 'subNavBg', 'accent', 'linkColor', 'linkHoverColor', 'majorHeadingBg', 'majorHeadingTextColor', 'subNavTextColor',
        'chromeTextColor', 'chromeHoverColor', 'subNavHoverColor', 'contentBg', 'contentAltBg', 'contentHighlightBg', 'textColor', 'pageBg', 'minorHeadingTextColor',
        'textColorMuted', 'textColorDimmed', 'textColorEmphasized', 'textColorFeature', 'borderColor', 'borderColorLight', 'borderColorHeavy',
        'inputBgColor', 'inputTextColor', 'inputBorderColor', 'controlColor', 'focusColor', 'buttonPrimaryBg', 'buttonPrimaryColor',
        'buttonPrimaryHoverBg', 'buttonCtaBg', 'buttonCtaColor', 'selectedItemBgColor', 'selectedItemColor',
        'paletteColor1', 'paletteColor2', 'paletteColor3', 'paletteColor4', 'paletteColor5', 'logoColor', 'metaThemeColor',
    ];

    private const EFFECTS = [null, 'confetti', 'hearts', 'petals', 'sparks', 'leaves', 'ghosts', 'snow'];

    public static function load(bool $validateAssets = false): array
    {
        $path = '/opt/storm-theme/catalog.json';
        $catalog = RequiredFile::jsonArray($path);
        if (!array_key_exists('version', $catalog) || $catalog['version'] !== 4) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$path}: version must be integer 4, got " . self::describeKey($catalog, 'version'));
        }
        if (!array_key_exists('timeZone', $catalog) || $catalog['timeZone'] !== 'America/Los_Angeles') {
            throw new \RuntimeException("Invalid Storm theme catalog in {$path}: timeZone must be 'America/Los_Angeles', got " . self::describeKey($catalog, 'timeZone'));
        }
        if (!array_key_exists('scenery', $catalog) || !is_array($catalog['scenery'])) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$path}: scenery must be an object, got " . self::describeKey($catalog, 'scenery'));
        }
        if (!array_key_exists('themes', $catalog) || !is_array($catalog['themes']) || $catalog['themes'] === []) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$path}: themes must be a non-empty list, got " . self::describeKey($catalog, 'themes'));
        }
        $sceneryKeys = self::validateScenery($catalog['scenery'], $path, $validateAssets);
        self::validateThemes($catalog['themes'], $sceneryKeys, $path, $validateAssets);
        return $catalog;
    }

    /**
     * @param array<mixed> $scenery
     * @return array<string, true>
     */
    private static function validateScenery(array $scenery, string $catalogPath, bool $validateAssets): array
    {
        $keys = [];
        foreach ($scenery as $sceneKey => $scene) {
            if (!is_string($sceneKey) || $sceneKey === '') {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: scenery keys must be non-empty strings");
            }
            if (!is_array($scene)) {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: scenery.{$sceneKey} must be an object, got " . get_debug_type($scene));
            }
            foreach (['desktop', 'mobile'] as $variant) {
                $assetPath = self::requireString($scene, $variant, "scenery.{$sceneKey}.{$variant}", $catalogPath);
                self::validateAsset($assetPath, "scenery.{$sceneKey}.{$variant}", $catalogPath, $validateAssets);
            }
            $keys[$sceneKey] = true;
        }
        return $keys;
    }

    /**
     * @param array<mixed> $themes
     * @param array<string, true> $sceneryKeys
     */
    private static function validateThemes(array $themes, array $sceneryKeys, string $catalogPath, bool $validateAssets): void
    {
        $ids = [];
        $windows = [];
        foreach ($themes as $index => $theme) {
            $themePath = "themes[{$index}]";
            if (!is_array($theme)) {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath} must be an object, got " . get_debug_type($theme));
            }
            $themeId = self::requireString($theme, 'id', "{$themePath}.id", $catalogPath);
            if (!preg_match('/^[a-z]+$/D', $themeId) || $themeId === 'auto' || isset($ids[$themeId])) {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.id ('{$themeId}') is invalid or duplicate");
            }
            $themePath = "themes[{$themeId}]";
            $name = self::requireString($theme, 'name', "{$themePath}.name", $catalogPath);
            if ($name === '') {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.name must be a non-empty string");
            }
            $scene = self::requireString($theme, 'scenery', "{$themePath}.scenery", $catalogPath);
            if (!isset($sceneryKeys[$scene])) {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.scenery references unknown scenery '{$scene}'");
            }
            $ids[$themeId] = true;
            self::validateDecoration($theme, $themePath, $catalogPath, $validateAssets);
            self::validateModes($theme, $themePath, $catalogPath, $validateAssets);
            self::validateFestival($theme, $themePath, $catalogPath, $windows);
        }
        $missingBase = array_diff(['normal', 'spring', 'summer', 'autumn', 'winter'], array_keys($ids));
        if ($missingBase !== []) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: missing base seasons [" . implode(', ', $missingBase) . ']');
        }
    }

    /** @param array<mixed> $theme */
    private static function validateDecoration(array $theme, string $themePath, string $catalogPath, bool $validateAssets): void
    {
        if (!array_key_exists('decoration', $theme)) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.decoration must be a string or null, got missing");
        }
        if ($theme['decoration'] === null) {
            return;
        }
        if (!is_string($theme['decoration'])) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.decoration must be a string or null, got " . get_debug_type($theme['decoration']));
        }
        self::validateAsset($theme['decoration'], "{$themePath}.decoration", $catalogPath, $validateAssets);
    }

    /** @param array<mixed> $theme */
    private static function validateModes(array $theme, string $themePath, string $catalogPath, bool $validateAssets): void
    {
        $palettes = self::requireArray($theme, 'palettes', "{$themePath}.palettes", $catalogPath);
        $logos = self::requireArray($theme, 'logos', "{$themePath}.logos", $catalogPath);
        $contentLogos = self::requireArray($theme, 'contentLogos', "{$themePath}.contentLogos", $catalogPath);
        foreach (['light', 'dark'] as $mode) {
            $palette = self::requireArray($palettes, $mode, "{$themePath}.palettes.{$mode}", $catalogPath);
            $missingKeys = array_diff(self::PALETTE_KEYS, array_keys($palette));
            $extraKeys = array_diff(array_keys($palette), self::PALETTE_KEYS);
            if ($missingKeys !== [] || $extraKeys !== []) {
                $parts = [];
                if ($missingKeys !== []) {
                    $parts[] = 'missing [' . implode(', ', $missingKeys) . ']';
                }
                if ($extraKeys !== []) {
                    $parts[] = 'unexpected [' . implode(', ', $extraKeys) . ']';
                }
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.palettes.{$mode} has invalid keys (" . implode('; ', $parts) . ')');
            }
            foreach ($palette as $colorKey => $color) {
                if (!is_string($color) || !preg_match('/^#[a-f0-9]{6}$/iD', $color)) {
                    throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.palettes.{$mode}.{$colorKey} must be a #rrggbb hex string, got " . get_debug_type($color));
                }
            }
            self::validateAsset(self::requireString($logos, $mode, "{$themePath}.logos.{$mode}", $catalogPath), "{$themePath}.logos.{$mode}", $catalogPath, $validateAssets);
            self::validateAsset(self::requireString($contentLogos, $mode, "{$themePath}.contentLogos.{$mode}", $catalogPath), "{$themePath}.contentLogos.{$mode}", $catalogPath, $validateAssets);
        }
    }

    /**
     * @param array<mixed> $theme
     * @param array<int, true> $windows
     */
    private static function validateFestival(array $theme, string $themePath, string $catalogPath, array &$windows): void
    {
        if (!array_key_exists('effect', $theme)) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.effect must be a supported holiday effect or null, got missing");
        }
        if (!array_key_exists('window', $theme)) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.window must be a 2-element [start, end] list or null, got missing");
        }
        if (!in_array($theme['effect'], self::EFFECTS, true)) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.effect must be a supported holiday effect or null, got " . get_debug_type($theme['effect']));
        }
        if ($theme['effect'] !== null && $theme['window'] === null) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.effect requires a non-null window");
        }
        if ($theme['window'] === null) {
            return;
        }
        if (!is_array($theme['window']) || !array_is_list($theme['window']) || count($theme['window']) !== 2) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.window must be a 2-element [start, end] list or null, got " . get_debug_type($theme['window']));
        }
        [$start, $end] = $theme['window'];
        if (!is_int($start) || !is_int($end) || $start > $end
            || !checkdate(intdiv($start, 100), $start % 100, 2024)
            || !checkdate(intdiv($end, 100), $end % 100, 2024)) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.window must be a valid [MMDD, MMDD] integer date range");
        }
        for ($day = $start; $day <= $end; $day++) {
            if (isset($windows[$day])) {
                throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$themePath}.window overlaps another festival window on day {$day}");
            }
            $windows[$day] = true;
        }
    }

    private static function validateAsset(string $assetPath, string $location, string $catalogPath, bool $validateAssets): void
    {
        if (!preg_match('/^[a-z\/-]+\.(jpg|svg)$/D', $assetPath) || str_contains($assetPath, '..')
            || ($validateAssets && !is_file('/opt/storm-theme/assets/' . $assetPath))) {
            throw new \RuntimeException("Invalid or missing Storm theme asset at {$location} in {$catalogPath}: {$assetPath}");
        }
    }

    /**
     * @param array<mixed> $container
     * @return array<mixed>
     */
    private static function requireArray(array $container, string $key, string $location, string $catalogPath): array
    {
        if (!array_key_exists($key, $container) || !is_array($container[$key])) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$location} must be an object, got " . self::describeKey($container, $key));
        }
        return $container[$key];
    }

    /** @param array<mixed> $container */
    private static function requireString(array $container, string $key, string $location, string $catalogPath): string
    {
        if (!array_key_exists($key, $container) || !is_string($container[$key])) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$catalogPath}: {$location} must be a string, got " . self::describeKey($container, $key));
        }
        return $container[$key];
    }

    /** @param array<mixed> $container */
    private static function describeKey(array $container, string $key): string
    {
        return array_key_exists($key, $container) ? get_debug_type($container[$key]) : 'missing';
    }

    /** The season the forum shows, from the registry value that storm:policy writes. */
    public static function season(mixed $registered): string
    {
        if (!is_string($registered) || $registered === '') {
            throw new \RuntimeException('The forum season is unset: the registry has no stormForumSeason. Run storm:policy to set it.');
        }
        return $registered;
    }

    public static function theme(string $id): array
    {
        foreach (self::load()['themes'] as $theme) {
            if ($theme['id'] === $id) {
                return $theme;
            }
        }
        throw new \RuntimeException('Unknown Storm theme: ' . $id);
    }
}
