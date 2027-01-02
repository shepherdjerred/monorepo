<?php

declare(strict_types=1);

// The few XenForo calls that sessions-ended.php reaches. Written from the forum's
// own calls; it contains no licensed code.

namespace StormForumSessions;

final class Options
{
    public string $boardUrl = '';
}

final class Database
{
    public function fetchOne(string $sql, mixed $params = null): int
    {
        return 4012070;
    }
}

final class Jobs
{
    /** @var list<array<string, mixed>> */
    public static array $queued = [];

    /** @param array<string, mixed> $params */
    public function enqueueUnique(string $key, string $class, array $params, bool $manual): void
    {
        self::$queued[] = ['key' => $key, 'class' => $class, 'manual' => $manual] + $params;
    }
}

final class App
{
    public function jobManager(): Jobs
    {
        return new Jobs();
    }
}

final class Xf
{
    public static function app(): App
    {
        return new App();
    }

    public static function db(): Database
    {
        return new Database();
    }

    public static function options(): Options
    {
        $options = new Options();
        $options->boardUrl = (string) getenv('FORUM_URL');
        return $options;
    }
}

class_alias(Xf::class, 'XF');
