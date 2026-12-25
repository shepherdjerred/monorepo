<?php

declare(strict_types=1);

// The services, replies and controllers of the in-memory XenForo in
// missing-records-xf.php, which loads this file.

namespace StormForumFixture;

class Service
{
    public function __construct(protected App $app) {}

    protected function em(): Manager
    {
        return $this->app->em();
    }

    protected function db(): Database
    {
        return $this->app->db();
    }

    protected function repository(string $name): Repository
    {
        return $this->app->repository($name);
    }

    protected function service(string $name, mixed ...$arguments): WriteService
    {
        return new WriteService();
    }
}

class MergeResult
{
    public function isCompleted(): bool
    {
        return true;
    }
}

class MergeService extends Service
{
    private ?Entity $source = null;

    private ?Entity $target = null;

    public function setSource(Entity $source): static
    {
        $this->source = $source;
        return $this;
    }

    public function setTarget(Entity $target): static
    {
        $this->target = $target;
        return $this;
    }

    public function getSource(): ?Entity
    {
        return $this->source;
    }

    public function getTarget(): ?Entity
    {
        return $this->target;
    }

    /**
     * @param int $maxRunTime
     * @return MergeResult
     */
    public function merge($maxRunTime = 0)
    {
        return new MergeResult();
    }
}

class Reply
{
    public function __construct(private readonly int $code) {}

    public function getResponseCode(): int
    {
        return $this->code;
    }
}

class Redirect extends Reply
{
    public function __construct(private readonly string $url)
    {
        parent::__construct(301);
    }

    public function getUrl(): string
    {
        return $this->url;
    }
}

class Controller
{
    /** The request of a browser that sends no Origin header. */
    public function __get(string $name): object
    {
        return new class {
            public function getServer(string $key): string
            {
                return '';
            }

            public function getRoutePath(): string
            {
                return World::$input['route'] ?? '';
            }
        };
    }

    protected function app(): App
    {
        return Xf::app();
    }

    protected function em(): Manager
    {
        return new Manager();
    }

    protected function filter(string $name, string $type): int|string
    {
        $value = World::$input[$name] ?? '';
        return $type === 'uint' ? (int) $value : $value;
    }

    protected function notFound(): Reply
    {
        return new Reply(404);
    }

    /** @param array<string, mixed> $parameters */
    protected function buildLink(string $link, ?Entity $data = null, array $parameters = []): string
    {
        return new Router()->buildLink($link, $data);
    }

    protected function redirectPermanently(string $url): Reply
    {
        return new Redirect($url);
    }
}

/** XenForo's own profile and discussion pages, which the add-on extends. */
class NativePage extends Controller
{
    /** @return Reply */
    public function actionIndex(Entity $params)
    {
        return new Reply(200);
    }

    protected function assertViewableUser(int $userId): Entity
    {
        return new Entity(['id' => $userId]);
    }

    protected function assertViewableThread(int $threadId): Entity
    {
        return new Entity(['id' => $threadId]);
    }
}
