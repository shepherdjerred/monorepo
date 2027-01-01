<?php

/** @phpstan-import-type RepositoryMap from \XF\App */
final class XF
{
    /** @var string */
    public static $version;

    /** @var int */
    public static $versionId;

    /** @var int */
    public static $time;

    public static function start(string $rootDirectory): void {}

    /** @return \XF\App */
    public static function app() {}

    /**
     * @template TApp of \XF\App
     * @param class-string<TApp> $appClass
     * @return TApp
     */
    public static function setupApp($appClass) {}

    /** @return \XF\Db\AbstractAdapter */
    public static function db() {}

    /** @return \League\Flysystem\MountManager */
    public static function fs() {}

    /** @return \XF\Options */
    public static function options() {}

    /** @return \XF\Session\Session */
    public static function session() {}

    /** @return \XF\Entity\User */
    public static function visitor() {}

    /**
     * @template TResult
     * @param callable(): TResult $action
     * @return TResult
     */
    public static function asVisitor(\XF\Entity\User $user, callable $action) {}

    /**
     * @template TName of key-of<RepositoryMap>
     * @param TName $identifier
     * @return RepositoryMap[TName]
     */
    public static function repository($identifier) {}

    /** @return mixed */
    public static function config(string $key) {}

    /** Runs after the page's own work. Source: lw-addons/XenForo2-SelfAccountDelete (MIT), as are mailer() and XF\Mail\Mail. */
    public static function runLater(callable $action): void {}

    /** @return \XF\Mail\Mailer */
    public static function mailer() {}

    public static function triggerRunOnce(bool $rethrow = false): void {}

    public static function updateTime(): void {}

    /** @return string */
    public static function generateRandomString(int $length) {}
}
