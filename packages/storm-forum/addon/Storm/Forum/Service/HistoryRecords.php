<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(RequiredFile::class)) {
    require_once __DIR__ . '/RequiredFile.php';
}

/**
 * What the history import reads and cannot do without: each failure names it.
 *
 * @phpstan-import-type EntityMap from \XF\Mvc\Entity\Manager
 */
final class HistoryRecords
{
    private const CORPUS = '/opt/storm-forum/config/history.json';

    /**
     * The reviewed corpus that the import and account merges both work from.
     *
     * @return array{version: mixed, users: mixed, attachments: mixed, threads: mixed, ...}
     */
    public static function corpus(): array
    {
        $history = RequiredFile::jsonArray(self::CORPUS);
        if (!isset($history['version'], $history['users'], $history['attachments'], $history['threads'])) {
            throw new \RuntimeException('Unexpected JSON in ' . self::CORPUS . ': it needs version, users, attachments and threads');
        }
        if (!in_array($history['version'], [2, 3], true)) {
            throw new \RuntimeException('Unknown history corpus version in ' . self::CORPUS);
        }
        return $history;
    }

    /**
     * A mapped record can be deleted while the import runs. Without this check the
     * import fails on null, or writes a link that points at no record.
     *
     * @template TName of key-of<EntityMap>
     * @param TName $type
     * @param list<string> $with
     * @return EntityMap[TName]
     */
    public static function find(\XF\App $app, $type, mixed $id, array $with = []): \XF\Mvc\Entity\Entity
    {
        $nativeId = self::id($id);
        $entity = $nativeId === null ? null : $app->em()->find($type, $nativeId, $with);
        if ($entity === null) {
            throw new \RuntimeException("Historical import needs a missing record: {$type} " . json_encode($id, JSON_THROW_ON_ERROR));
        }
        return $entity;
    }

    /** A stored native ID, which older registry maps can hold as a string; null when it is no ID. */
    public static function id(mixed $value): ?int
    {
        $id = is_string($value) && preg_match('/^[0-9]+$/D', $value) === 1 ? (int) $value : $value;
        return is_int($id) && $id > 0 ? $id : null;
    }

    /** The account a historical record belongs to; $missing is the error when the registry maps none. */
    public static function owner(mixed $userId, string $missing): int
    {
        return self::id($userId) ?? throw new \RuntimeException($missing);
    }

    /** The path of an archived link, without the old forum's /xf prefix. */
    public static function linkPath(string $url): string
    {
        $path = parse_url($url, PHP_URL_PATH);
        if (!is_string($path)) {
            throw new \RuntimeException('Cannot read the path of an archived link: ' . $url);
        }
        return str_starts_with($path, '/xf/') ? substr($path, 3) : $path;
    }
}
