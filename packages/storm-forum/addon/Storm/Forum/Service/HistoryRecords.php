<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * What the history import reads and cannot do without: each failure names it.
 *
 * @phpstan-import-type EntityMap from \XF\Mvc\Entity\Manager
 */
final class HistoryRecords
{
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
