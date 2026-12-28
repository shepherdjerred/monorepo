<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(ErrorScrubber::class)) {
    require_once __DIR__ . '/ErrorScrubber.php';
}

/**
 * What an error report says about each exception: its type, its message without
 * credentials, and where it was thrown. Call arguments are never read, because
 * they hold passwords and request data that no pattern can recognize.
 *
 * Exceptions run from the deepest cause to the one that was caught, and frames
 * from the oldest call to the throw. Errors expects both in that order.
 *
 * @phpstan-type ErrorFrame array{file:?string,line:int,function:?string}
 * @phpstan-type ReportedError array{type:string,message:string,frames:list<ErrorFrame>}
 */
final class ErrorDetails
{
    private const MAX_FRAMES = 50;

    /**
     * @param list<\Throwable> $chain the caught exception first
     * @return list<ReportedError>
     */
    public static function fromChain(array $chain): array
    {
        $exceptions = [];
        foreach (array_reverse($chain) as $error) {
            $calls = [];
            foreach (array_slice($error->getTrace(), 0, self::MAX_FRAMES) as $call) {
                $calls[] = [
                    'file' => $call['file'] ?? null,
                    'line' => $call['line'] ?? 0,
                    'function' => ($call['class'] ?? '') . ($call['type'] ?? '') . $call['function'],
                ];
            }
            $exceptions[] = self::exception(get_class($error), $error->getMessage(), $error->getFile(), $error->getLine(), $calls);
        }
        return $exceptions;
    }

    /**
     * The one exception a row of XenForo's error log keeps. Its trace is PHP's text form:
     * `#0 src/XF/App.php(12): XF\App->run('argument')`.
     *
     * @return list<ReportedError>
     */
    public static function fromLog(mixed $row): array
    {
        if (!is_array($row) || !is_numeric($row['line'] ?? null)) {
            throw new \RuntimeException('Invalid row in the XenForo error log');
        }
        $calls = [];
        foreach (explode("\n", self::text($row['trace_string'] ?? null)) as $text) {
            if (count($calls) === self::MAX_FRAMES
                || preg_match('/^#(\d+) (?:\[internal function\]|([^\r\n]+?)\((\d+)\)): ([^(\r\n]+)\(/', $text, $match) !== 1
                || (int) $match[1] !== count($calls)) {
                continue;
            }
            $calls[] = [
                'file' => $match[2] === '' ? null : $match[2],
                'line' => (int) $match[3],
                'function' => $match[4],
            ];
        }
        return [self::exception(
            self::text($row['exception_type'] ?? null),
            self::text($row['message'] ?? null),
            self::text($row['filename'] ?? null),
            (int) $row['line'],
            $calls,
        )];
    }

    /**
     * Exceptions read back from the spool.
     *
     * @return list<ReportedError>
     */
    public static function parse(mixed $value): array
    {
        $exceptions = [];
        foreach (self::items($value) as $item) {
            $fields = self::fields($item, ['type', 'message', 'frames']);
            $frames = [];
            foreach (self::items($fields['frames'] ?? null) as $frame) {
                $frames[] = self::frame($frame);
            }
            $exceptions[] = [
                'type' => self::text($fields['type'] ?? null),
                'message' => self::text($fields['message'] ?? null),
                'frames' => $frames,
            ];
        }
        return $exceptions;
    }

    /**
     * PHP pairs each called function with the line that called it. A stack frame
     * names the function that the line is in, which is the next call's.
     *
     * @param list<ErrorFrame> $calls the newest call first
     * @return ReportedError
     */
    private static function exception(string $type, string $message, string $file, int $line, array $calls): array
    {
        $frames = [];
        $location = ['file' => $file, 'line' => $line];
        foreach ($calls as $call) {
            $frames[] = [...self::location($location['file'], $location['line']), 'function' => self::name($call['function'] ?? '')];
            $location = $call;
        }
        $frames[] = [...self::location($location['file'], $location['line']), 'function' => null];
        return [
            'type' => self::name($type),
            'message' => ErrorScrubber::scrubText($message),
            'frames' => array_reverse($frames),
        ];
    }

    /** @return array{file:?string,line:int} */
    private static function location(?string $file, int $line): array
    {
        if ($file === null) {
            return ['file' => null, 'line' => 0];
        }
        $path = ErrorBoundary::normalizeAddonFilename($file)
            ?? (str_starts_with($file, '/app/forum/') ? substr($file, strlen('/app/forum/')) : $file);
        return ['file' => mb_scrub($path, 'UTF-8'), 'line' => max(0, $line)];
    }

    /** A class or function name. An anonymous class carries its file after a NUL byte. */
    private static function name(string $name): string
    {
        return mb_scrub(explode("\0", $name, 2)[0], 'UTF-8');
    }

    /** @return ErrorFrame */
    private static function frame(mixed $value): array
    {
        $fields = self::fields($value, ['file', 'line', 'function']);
        $line = $fields['line'] ?? null;
        if (!is_int($line) || $line < 0) {
            throw new \RuntimeException('Invalid stack line in error record');
        }
        return [
            'file' => ($fields['file'] ?? null) === null ? null : self::text($fields['file']),
            'line' => $line,
            'function' => ($fields['function'] ?? null) === null ? null : self::text($fields['function']),
        ];
    }

    /** @return list<mixed> */
    private static function items(mixed $value): array
    {
        if (!is_array($value) || !array_is_list($value)) {
            throw new \RuntimeException('Expected a list in error record');
        }
        return $value;
    }

    /**
     * @param list<string> $keys
     * @return array<mixed>
     */
    private static function fields(mixed $value, array $keys): array
    {
        if (!is_array($value) || array_keys($value) !== $keys) {
            throw new \RuntimeException('Unexpected keys in error record');
        }
        return $value;
    }

    private static function text(mixed $value): string
    {
        if (!is_string($value)) {
            throw new \RuntimeException('Expected text in error record');
        }
        return $value;
    }
}
