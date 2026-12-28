<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(ErrorDetails::class)) {
    require_once __DIR__ . '/ErrorDetails.php';
}

/**
 * In-process Throwable boundary for Storm Forum add-on entrypoints.
 *
 * Records unexpected failures (including failures later wrapped by external
 * XenForo or vendor code) with their messages, causes and stacks, then rethrows
 * unchanged to preserve native XenForo handling. Credentials are removed, and
 * trace arguments, request state and user data are never recorded.
 *
 * @phpstan-import-type ReportedError from ErrorDetails
 */
final class ErrorBoundary
{
    public const DEFAULT_SPOOL_PATH = '/var/lib/storm-forum/addon-errors.ndjson';
    public const FILENAME_PATTERN = '/^src\/addons\/Storm\/Forum\/(?:[\w-]+\/)*[\w-]+\.php$/D';
    public const ENTRYPOINT_PATTERN = '/^[A-Za-z_\\\\][A-Za-z0-9_\\\\]{0,127}(?:::[A-Za-z0-9_]{1,64})?$/D';
    public const EXCEPTION_CLASS_PATTERN = '/^[A-Za-z_\\\\][A-Za-z0-9_\\\\]{0,127}$/D';

    /** Reads files for other code, so a failure in it belongs to the line that asked. */
    private const FILE_READER = 'src/addons/Storm/Forum/Service/RequiredFile.php';

    private static ?string $spoolPathOverride = null;
    private static ?\WeakMap $recorded = null;

    public static function setSpoolPathForTesting(?string $path): void
    {
        self::$spoolPathOverride = $path;
    }

    public static function resetForTesting(): void
    {
        self::$spoolPathOverride = null;
        self::$recorded = null;
    }

    public static function spoolPath(): string
    {
        return self::$spoolPathOverride ?? self::DEFAULT_SPOOL_PATH;
    }

    /**
     * Execute a Storm Forum entrypoint inside a recording Throwable boundary.
     *
     * @template T
     * @param callable(): T $callback
     * @return T
     */
    public static function run(
        string $entrypoint,
        callable $callback,
        ?string $fallbackFile = null,
        int $fallbackLine = 0,
        ?int $now = null,
    ): mixed {
        try {
            return $callback();
        } catch (\Throwable $error) {
            if (!self::isExpectedControlFlow($error) && !self::wasRecorded($error)) {
                try {
                    self::record($entrypoint, $error, $fallbackFile, $fallbackLine, $now);
                } catch (\Throwable) {
                    // Never mask the original failure if spool persistence fails.
                }
                self::markRecorded($error);
            }
            throw $error;
        }
    }

    public static function isExpectedControlFlow(\Throwable $error): bool
    {
        return is_a($error, 'XF\\Mvc\\Reply\\Exception')
            || is_a($error, 'XF\\PrintableException')
            || is_a($error, 'Storm\\Forum\\Cli\\Command\\InvalidAnnouncement');
    }

    public static function normalizeAddonFilename(string $path): ?string
    {
        $normalized = str_replace('\\', '/', $path);
        if (preg_match('#(?:^|/)src/addons/Storm/Forum/((?:[\w-]+/)*[\w-]+\.php)$#D', $normalized, $match) === 1
            || preg_match('#(?:^|/)addon/Storm/Forum/((?:[\w-]+/)*[\w-]+\.php)$#D', $normalized, $match) === 1) {
            $candidate = 'src/addons/Storm/Forum/' . $match[1];
            return preg_match(self::FILENAME_PATTERN, $candidate) === 1 ? $candidate : null;
        }
        return null;
    }

    /**
     * Describe an exception chain and the add-on code that it belongs to.
     *
     * @return array{schema:int,id:string,occurred_at:int,filename:string,line:int,entrypoint:string,origin:string,exception_class:string,exceptions:list<ReportedError>}|null
     */
    public static function attribute(
        \Throwable $error,
        string $entrypoint,
        ?string $fallbackFile = null,
        int $fallbackLine = 0,
        ?int $now = null,
    ): ?array {
        $chain = self::exceptionChain($error);
        $reversed = array_reverse($chain);

        $filename = null;
        $line = 0;
        $origin = null;

        foreach ($reversed as $throwable) {
            $candidate = self::normalizeAddonFilename($throwable->getFile());
            if ($candidate !== null && $candidate !== self::FILE_READER) {
                $filename = $candidate;
                $line = max(0, (int) $throwable->getLine());
                $origin = 'addon';
                break;
            }
        }

        if ($filename === null) {
            foreach ($reversed as $throwable) {
                foreach ($throwable->getTrace() as $frame) {
                    if (!isset($frame['file']) || !is_string($frame['file'])) {
                        continue;
                    }
                    $candidate = self::normalizeAddonFilename($frame['file']);
                    if ($candidate !== null && $candidate !== self::FILE_READER && $candidate !== 'src/addons/Storm/Forum/Service/ErrorBoundary.php') {
                        $filename = $candidate;
                        $line = max(0, (int) ($frame['line'] ?? 0));
                        $origin = 'trace';
                        break 2;
                    }
                }
            }
        }

        if ($filename === null && $fallbackFile !== null) {
            $candidate = self::normalizeAddonFilename($fallbackFile);
            if ($candidate !== null) {
                $filename = $candidate;
                $line = max(0, $fallbackLine);
                $origin = 'entrypoint';
            }
        }

        if ($filename === null || $origin === null) {
            return null;
        }

        $safeEntrypoint = preg_match(self::ENTRYPOINT_PATTERN, $entrypoint) === 1
            ? $entrypoint
            : 'Storm\\Forum\\Unknown';
        $rawClass = get_class($error);
        $safeClass = !str_contains($rawClass, '@')
            && !str_contains($rawClass, "\0")
            && preg_match(self::EXCEPTION_CLASS_PATTERN, $rawClass) === 1
            ? $rawClass
            : 'Throwable';

        return [
            'schema' => 2,
            'id' => bin2hex(random_bytes(16)),
            'occurred_at' => $now ?? time(),
            'filename' => $filename,
            'line' => $line,
            'entrypoint' => $safeEntrypoint,
            'origin' => $origin,
            'exception_class' => $safeClass,
            'exceptions' => ErrorDetails::fromChain($chain),
        ];
    }

    public static function record(
        string $entrypoint,
        \Throwable $error,
        ?string $fallbackFile = null,
        int $fallbackLine = 0,
        ?int $now = null,
    ): void {
        $record = self::attribute($error, $entrypoint, $fallbackFile, $fallbackLine, $now);
        if ($record === null) {
            return;
        }
        $path = self::spoolPath();
        $directory = dirname($path);
        if (!is_dir($directory) && !@mkdir($directory, 0770, true) && !is_dir($directory)) {
            return;
        }
        $line = json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES) . "\n";
        $handle = @fopen($path, 'c+');
        if ($handle === false) {
            return;
        }
        try {
            if (!flock($handle, LOCK_EX)) {
                return;
            }
            try {
                if (fseek($handle, 0, SEEK_END) !== 0) {
                    return;
                }
                fwrite($handle, $line);
                fflush($handle);
            } finally {
                flock($handle, LOCK_UN);
            }
        } finally {
            fclose($handle);
        }
    }

    /** @return list<\Throwable> */
    private static function exceptionChain(\Throwable $error): array
    {
        $chain = [];
        $seen = [];
        $current = $error;
        for ($depth = 0; $current !== null && $depth < 16; $depth++) {
            $objectId = spl_object_id($current);
            if (isset($seen[$objectId])) {
                break;
            }
            $seen[$objectId] = true;
            $chain[] = $current;
            $current = $current->getPrevious();
        }
        return $chain;
    }

    private static function wasRecorded(\Throwable $error): bool
    {
        if (self::$recorded === null) {
            return false;
        }
        foreach (self::exceptionChain($error) as $throwable) {
            if (isset(self::$recorded[$throwable])) {
                self::markRecorded($error);
                return true;
            }
        }
        return false;
    }

    private static function markRecorded(\Throwable $error): void
    {
        self::$recorded ??= new \WeakMap();
        foreach (self::exceptionChain($error) as $throwable) {
            self::$recorded[$throwable] = true;
        }
    }
}
