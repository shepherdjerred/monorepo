<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Reads a file the forum cannot work without: each failure names the path and the cause.
 *
 * It loads nothing else, so `runtime/` and the theme build can require it by path
 * when no XenForo autoloader is running.
 */
final class RequiredFile
{
    public static function contents(string $path): string
    {
        return self::checked($path, static fn(): string|false => file_get_contents($path));
    }

    public static function sha256(string $path): string
    {
        return self::checked($path, static fn(): string|false => hash_file('sha256', $path));
    }

    /** A JSON value of any type; `$objects` keeps JSON objects as `stdClass`. */
    public static function json(string $path, bool $objects = false): mixed
    {
        $contents = self::contents($path);
        try {
            return json_decode($contents, !$objects, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException $error) {
            throw new \RuntimeException("Malformed JSON in {$path}: {$error->getMessage()}", 0, $error);
        }
    }

    /**
     * A JSON object or list. A caller that needs particular keys checks them and names the path.
     *
     * @return array<mixed>
     */
    public static function jsonArray(string $path): array
    {
        $value = self::json($path);
        if (!is_array($value)) {
            throw new \RuntimeException("Unexpected JSON in {$path}: expected an object or list, got " . get_debug_type($value));
        }
        return $value;
    }

    /**
     * PHP reports why a read failed only as a warning, and returns data with some of
     * them (a directory reads as ""). Either one fails here.
     *
     * @param \Closure(): (string|false) $read
     */
    private static function checked(string $path, \Closure $read): string
    {
        $warning = null;
        set_error_handler(static function (int $level, string $message) use (&$warning): bool {
            $warning = $message;
            return true;
        });
        try {
            $result = $read();
        } finally {
            restore_error_handler();
        }
        if ($result === false || $warning !== null) {
            throw new \RuntimeException("Cannot read {$path}: " . ($warning ?? 'the read returned nothing'));
        }
        return $result;
    }
}
