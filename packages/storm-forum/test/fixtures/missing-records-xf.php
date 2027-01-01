<?php

declare(strict_types=1);

// A small in-memory XenForo for missing-records.php, unreadable-files.php and strict-types.php. Written from the forum's
// own calls; it contains no licensed code. The aliases at the end give the
// add-on the names it expects.

namespace StormForumFixture;

require __DIR__ . '/missing-records-xf-pages.php';

final class World
{
    /** @var array<string, Entity> records by "short name:id" */
    public static array $records = [];

    /** @var array<string, Entity> the records when the transaction began */
    private static array $saved = [];

    /** @var array<string, int> lookups that still find a record before it is deleted */
    public static array $deletedAfter = [];

    /** @var array<string, mixed> */
    public static array $registry = [];

    /** @var array<string, string> request input */
    public static array $input = [];

    /** @var list<string> transaction calls, in order */
    public static array $transactions = [];

    public static string $storedMessage = '';

    /** @var array<string, string>|false the row fetchRow() finds */
    public static array|false $row = false;

    /** @var list<list<mixed>> permission and option writes, in order */
    public static array $writes = [];

    /** @param array<string, mixed> $registry */
    public static function reset(array $registry): void
    {
        self::$records = [];
        self::$deletedAfter = [];
        self::$registry = $registry;
        self::$input = [];
        self::$transactions = [];
        self::$storedMessage = '';
        self::$row = false;
        self::$writes = [];
    }

    public static function begin(): void
    {
        self::$transactions[] = 'begin';
        self::$saved = array_map(static fn(Entity $record): Entity => clone $record, self::$records);
    }

    public static function rollback(): void
    {
        self::$transactions[] = 'rollback';
        self::$records = self::$saved;
    }

    public static function value(string $record, string $field): mixed
    {
        return (self::$records[$record] ?? null)?->__get($field);
    }

    /** @param array<string, mixed> $values */
    public static function add(string $type, int $id, array $values = []): Entity
    {
        return self::$records["{$type}:{$id}"] = new Entity(['id' => $id] + $values);
    }
}

class Entity
{
    /** @param array<string, mixed> $values */
    public function __construct(private array $values = []) {}

    public function __get(string $name): mixed
    {
        return $this->values[$name] ?? null;
    }

    public function __set(string $name, mixed $value): void
    {
        $this->values[$name] = $value;
    }

    /** @param array<string, mixed> $values */
    public function bulkSet(array $values): void
    {
        $this->values = array_replace($this->values, $values);
    }

    public function setOption(string $name, mixed $value): void {}

    public function canView(): bool
    {
        return true;
    }

    public function rebuildCounters(): bool
    {
        return true;
    }

    public function isMemberOf(int $userGroupId): bool
    {
        return false;
    }

    public function getDataRelationOrDefault(): self
    {
        return new self([]);
    }

    public function getMasterPhrase(): self
    {
        return new self([]);
    }

    public function rebuildLastPost(): bool
    {
        return true;
    }

    public function save(): bool
    {
        return true;
    }

    public function getEntityId(): mixed
    {
        return $this->values['id'] ?? null;
    }
}

class Manager
{
    /**
     * Options and navigation entries have text IDs. Every other ID must be an int,
     * so a caller that hands over a stored string of digits fails here.
     *
     * @param list<string> $with
     */
    public function find(string $type, int|string $id, array $with = []): ?Entity
    {
        if ($type === 'XF:Option') {
            return new Entity(['id' => $id]);
        }
        if (is_string($id) && $type !== 'XF:Navigation') {
            throw new \TypeError("{$type} needs an int ID, string given");
        }
        $key = "{$type}:{$id}";
        $remaining = World::$deletedAfter[$key] ?? null;
        if ($remaining === 0) {
            return null;
        }
        if ($remaining !== null) {
            World::$deletedAfter[$key] = $remaining - 1;
        }
        return World::$records[$key] ?? null;
    }

    public function create(string $type): Entity
    {
        return $type === 'XF:Post' ? World::add($type, 701, ['post_id' => 701]) : new Entity(['id' => 1, 'user_group_id' => 1]);
    }

    public function clearEntityCache(): void {}
}

class Database
{
    public function fetchOne(string $sql, mixed $params = null): int|string
    {
        return match (true) {
            str_starts_with($sql, 'SELECT message ') => World::$storedMessage,
            str_starts_with($sql, 'SELECT COUNT') => 0,
            default => 1,
        };
    }

    /** @return array<string, string>|false */
    public function fetchRow(string $sql, mixed $params = null): array|false
    {
        return World::$row;
    }

    public function query(string $sql, mixed $params = null): void {}

    public function inTransaction(): bool
    {
        return false;
    }

    public function beginTransaction(): void
    {
        World::begin();
    }

    public function commit(): void
    {
        World::$transactions[] = 'commit';
    }

    public function rollback(): void
    {
        World::rollback();
    }

    public function rollbackAll(): void
    {
        World::rollback();
    }
}

class Registry
{
    public function get(string $key): mixed
    {
        return World::$registry[$key] ?? null;
    }

    public function set(string $key, mixed $value): void
    {
        World::$registry[$key] = $value;
    }

    public function delete(string $key): void
    {
        unset(World::$registry[$key]);
    }
}

class Router
{
    public function buildLink(string $link, ?Entity $data = null): string
    {
        $id = $data?->getEntityId();
        return 'https://forum.test/' . str_replace('canonical:', '', $link) . '/' . (is_int($id) ? $id : '');
    }
}

class Repository
{
    public function getGuestUser(): Entity
    {
        return new Entity(['user_id' => 0]);
    }

    /** @return array<string, array<string, bool>> */
    public function getPermissionsGrouped(): array
    {
        return [
            'general' => ['submitWithoutApproval' => true, 'editSignature' => true, 'requireTfa' => true, 'cleanSpam' => true, 'stormViewStaffStats' => true, 'viewNode' => true],
            'forum' => ['viewAttachment' => true, 'postThread' => true, 'postReply' => true, 'viewOthers' => true],
            'conversation' => ['start' => true, 'receive' => true],
            'profilePost' => ['post' => true, 'comment' => true],
        ];
    }

    public function rebuildThreadUserPostCounters(int $threadId): void {}

    public function rebuildThreadPostPositions(int $threadId): void {}

    public function updatePromotionsForUser(Entity $user): void {}

    public function updateOption(string $name, mixed $value): void
    {
        World::$writes[] = ['option', $name, $value];
    }

    public function rebuildReactionCache(): void {}

    public function rebuildReactionSpriteCache(): void {}

    public function triggerStyleDataRebuild(): void {}
}

class WriteService
{
    public function setUserGroup(?Entity $group): void
    {
        World::$writes[] = ['group', $group?->getEntityId()];
    }

    public function setContent(string $type, int $id): void
    {
        World::$writes[] = ['content', $type, $id];
    }

    /** @param array<string, array<string, string>> $values */
    public function updatePermissions(array $values): void
    {
        World::$writes[] = ['permissions', $values];
    }

    /** @param list<int> $groupIds */
    public function addUserGroupChange(int $userId, string $key, array $groupIds): void
    {
        World::$writes[] = ['membership', $userId, $key, $groupIds];
    }

    public function rebuildNestedSetInfo(): void {}

    public function rebuildFullPropertyMap(): void {}
}

class Jobs
{
    public function enqueueUnique(string $key, string $class): void {}
}

class App
{
    private readonly Database $database;

    private readonly Entity $options;

    public function __construct()
    {
        $this->database = new Database();
        $this->options = new Entity([]);
    }

    public function options(): Entity
    {
        return $this->options;
    }

    public function find(string $type, int|string $id): ?Entity
    {
        return $this->em()->find($type, $id);
    }

    public function service(string $name): WriteService
    {
        return new WriteService();
    }

    public function jobManager(): Jobs
    {
        return new Jobs();
    }

    public function em(): Manager
    {
        return new Manager();
    }

    public function db(): Database
    {
        return $this->database;
    }

    public function registry(): Registry
    {
        return new Registry();
    }

    public function router(string $type): Router
    {
        return new Router();
    }

    public function repository(string $name): Repository
    {
        return new Repository();
    }
}

class Xf
{
    public static string $version = '2.3.13';

    private static ?App $app = null;

    public static function app(): App
    {
        return self::$app ??= new App();
    }

    /** @param callable(): mixed $action */
    public static function asVisitor(Entity $user, callable $action): mixed
    {
        return $action();
    }
}

interface Input {}

interface Output {}

class ArrayInput implements Input
{
    /** @param array<string, bool> $options */
    public function __construct(private array $options) {}

    public function getOption(string $name): bool
    {
        return $this->options["--{$name}"] ?? false;
    }
}

class NullOutput implements Output
{
    public function writeln(string $line): void {}
}

abstract class Command
{
    abstract protected function execute(Input $input, Output $output): int;

    final public function run(Input $input, Output $output): int
    {
        return $this->execute($input, $output);
    }
}

foreach ([
    'XF' => Xf::class,
    'XF\App' => App::class,
    'XF\Pub\App' => App::class,
    'XF\DataRegistry' => Registry::class,
    'XF\Mvc\Entity\Entity' => Entity::class,
    'XF\Entity\Style' => Entity::class,
    'XF\Mvc\ParameterBag' => Entity::class,
    'XF\Mvc\Reply\AbstractReply' => Reply::class,
    'XF\Mvc\Reply\Redirect' => Redirect::class,
    'XF\Pub\Controller\AbstractController' => Controller::class,
    'XF\Service\AbstractService' => Service::class,
    'XF\Cli\Command\AbstractCommand' => Command::class,
    'Storm\Forum\Pub\Controller\XFCP_Member' => NativePage::class,
    'Storm\Forum\Pub\Controller\XFCP_Thread' => NativePage::class,
    'Storm\Forum\Service\XFCP_UserMerge' => MergeService::class,
    'Symfony\Component\Console\Input\InputInterface' => Input::class,
    'Symfony\Component\Console\Input\ArrayInput' => ArrayInput::class,
    'Symfony\Component\Console\Output\OutputInterface' => Output::class,
    'Symfony\Component\Console\Output\NullOutput' => NullOutput::class,
] as $alias => $class) {
    class_alias($class, $alias);
}

// Test-only filesystem boundary, like the one in history-source.php. PHPStan would
// read a declared function in the add-on's namespace as the add-on's own, so this
// one is written out.
$boundary = tempnam('/tmp', 'storm-files-');
if ($boundary === false || file_put_contents($boundary, <<<'PHP'
    <?php
    namespace Storm\Forum\Service;
    function file_get_contents(string $filename): string|false
    {
        // unreadable-files.php points a fixed path at a file of its own.
        if (isset($GLOBALS['stormFixtureFiles'][$filename])) {
            return \file_get_contents($GLOBALS['stormFixtureFiles'][$filename]);
        }
        return match ($filename) {
            '/opt/storm-forum/styles/frame.less' => false,
            '/opt/storm-forum/config/history.json' => json_encode($GLOBALS['stormFixtureHistory'], JSON_THROW_ON_ERROR),
            default => \file_get_contents($filename),
        };
    }
    PHP) === false) {
    throw new \RuntimeException('Cannot write the filesystem boundary');
}
require $boundary;
unlink($boundary);
