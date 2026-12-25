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

    public static function load(bool $validateAssets = false): array
    {
        $path = '/opt/storm-theme/catalog.json';
        $catalog = RequiredFile::jsonArray($path);
        if (!isset($catalog['version'], $catalog['timeZone'], $catalog['themes'], $catalog['scenery'])
            || $catalog['version'] !== 4 || $catalog['timeZone'] !== 'America/Los_Angeles'
            || !is_array($catalog['themes']) || $catalog['themes'] === [] || !is_array($catalog['scenery'])) {
            throw new \RuntimeException("Invalid Storm theme catalog in {$path}");
        }
        $ids = [];
        $asset = static function (string $path) use ($validateAssets): void {
            if (!preg_match('/^[a-z\/-]+\.(jpg|svg)$/D', $path) || str_contains($path, '..')
                || ($validateAssets && !is_file('/opt/storm-theme/assets/' . $path))) {
                throw new \RuntimeException('Invalid or missing Storm theme asset: ' . $path);
            }
        };
        foreach ($catalog['scenery'] as $scene) {
            $asset($scene['desktop']);
            $asset($scene['mobile']);
        }
        $windows = [];
        foreach ($catalog['themes'] as $theme) {
            if (!preg_match('/^[a-z]+$/D', $theme['id']) || $theme['id'] === 'auto' || isset($ids[$theme['id']])
                || !is_string($theme['name']) || $theme['name'] === '' || !is_string($theme['scenery']) || !isset($catalog['scenery'][$theme['scenery']])) {
                throw new \RuntimeException('Invalid or duplicate Storm theme');
            }
            $ids[$theme['id']] = true;
            if ($theme['decoration'] !== null) {
                $asset($theme['decoration']);
            }
            foreach (['light', 'dark'] as $mode) {
                $palette = $theme['palettes'][$mode];
                $keys = ['chromeBg','subNavBg','accent','linkColor','linkHoverColor','majorHeadingBg','majorHeadingTextColor','subNavTextColor',
                    'chromeTextColor','chromeHoverColor','subNavHoverColor','contentBg','contentAltBg','contentHighlightBg','textColor','pageBg','minorHeadingTextColor',
                    'textColorMuted','textColorDimmed','textColorEmphasized','textColorFeature','borderColor','borderColorLight','borderColorHeavy',
                    'inputBgColor','inputTextColor','inputBorderColor','controlColor','focusColor','buttonPrimaryBg','buttonPrimaryColor',
                    'buttonPrimaryHoverBg','buttonCtaBg','buttonCtaColor','selectedItemBgColor','selectedItemColor',
                    'paletteColor1','paletteColor2','paletteColor3','paletteColor4','paletteColor5','logoColor','metaThemeColor'];
                if (array_diff($keys, array_keys($palette)) || array_diff(array_keys($palette), $keys)) {
                    throw new \RuntimeException('Incomplete Storm theme palette');
                }
                foreach ($palette as $color) {
                    if (!is_string($color) || !preg_match('/^#[a-f0-9]{6}$/iD', $color)) {
                        throw new \RuntimeException('Invalid Storm theme color');
                    }
                }
                $asset($theme['logos'][$mode]);
                $asset($theme['contentLogos'][$mode]);
            }
            if (!in_array($theme['effect'], [null,'confetti','hearts','petals','sparks','leaves','ghosts','snow'], true)
                || ($theme['effect'] !== null && $theme['window'] === null)) {
                throw new \RuntimeException('Invalid Storm holiday effect');
            }
            if ($theme['window'] !== null) {
                [$start, $end] = $theme['window'];
                if (!is_int($start) || !is_int($end) || $start > $end
                    || !checkdate(intdiv($start, 100), $start % 100, 2024)
                    || !checkdate(intdiv($end, 100), $end % 100, 2024)) {
                    throw new \RuntimeException('Invalid Storm festival window');
                }
                for ($day = $start; $day <= $end; $day++) {
                    if (isset($windows[$day])) {
                        throw new \RuntimeException('Overlapping Storm festival windows');
                    }
                    $windows[$day] = true;
                }
            }
        }
        if (array_diff(['normal','spring','summer','autumn','winter'], array_keys($ids))) {
            throw new \RuntimeException('Missing Storm base season');
        }
        return $catalog;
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
