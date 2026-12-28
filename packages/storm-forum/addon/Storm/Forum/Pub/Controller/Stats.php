<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

/** XenForo is the authorization boundary; Stats is never given the user's session. */
final class Stats extends \XF\Pub\Controller\AbstractController
{
    private function prepareStatsRequest(): void
    {
        $this->app()->response()->setHeaders(['Cache-Control' => 'no-store, private', 'Vary' => 'Origin']);
        $origin = $this->request->getServer('HTTP_ORIGIN');
        if ($origin && $origin !== 'https://stats.ts-mc.net') {
            throw $this->exception($this->noPermission());
        }
        if ($origin) {
            $this->app()->response()->setHeaders(['Access-Control-Allow-Origin' => $origin, 'Access-Control-Allow-Credentials' => 'true']);
        }
        if ($this->request->getServer('REQUEST_METHOD') !== 'GET') {
            throw $this->exception($this->noPermission());
        }
    }

    private function json(array $data): \XF\Mvc\Reply\View
    {
        $reply = $this->view('Storm\Forum:Json', '', ['data' => $data]);
        $reply->setResponseType('json');
        return $reply;
    }

    private function authorized(): bool
    {
        $user = \XF::visitor();
        return (bool) $user->user_id && $user->hasPermission('general', 'stormViewStaffStats');
    }

    /** @return array{uuid: string, name: string}|null */
    private function linkedPlayer(): ?array
    {
        $user = \XF::visitor();
        $player = $user->user_id > 0 ? $user->storm_minecraft_player : null;
        if (!is_string($player['uuid'] ?? null) || !is_string($player['name'] ?? null)) {
            return null;
        }
        return ['uuid' => strtolower($player['uuid']), 'name' => $player['name']];
    }

    public function actionViewer(): \XF\Mvc\Reply\View
    {
        $this->prepareStatsRequest();
        $user = \XF::visitor();
        return $this->json([
            'viewer' => $user->user_id ? ['id' => $user->user_id, 'username' => $user->username] : null,
            'canView' => $this->authorized(),
            'linkedPlayer' => $this->linkedPlayer(),
        ]);
    }

    public function actionSocial(): \XF\Mvc\Reply\AbstractReply
    {
        return $this->proxyOwner('social', 'Your friends list is unavailable.');
    }

    public function actionConnection(): \XF\Mvc\Reply\AbstractReply
    {
        return $this->proxyOwner('connection', 'Your connection history is unavailable.');
    }

    private function proxyOwner(string $resource, string $unavailable): \XF\Mvc\Reply\AbstractReply
    {
        $this->prepareStatsRequest();
        // Always resolve the current link again, including for staff. No request
        // parameter or permission can select a different player's private data.
        $player = $this->linkedPlayer();
        if ($player === null) {
            return $this->noPermission();
        }
        $result = \Storm\Forum\Service\StaffStats::fetchOwner($resource, $player['uuid']);
        if ($result['status'] !== 200 || ($result['data']['uuid'] ?? null) !== $player['uuid']) {
            return $this->error($unavailable, 503);
        }
        return $this->json(['viewerId' => \XF::visitor()->user_id, $resource => $result['data']]);
    }

    private function proxy(string $path): \XF\Mvc\Reply\AbstractReply
    {
        $this->prepareStatsRequest();
        if (!$this->authorized()) {
            return $this->noPermission();
        }
        $result = \Storm\Forum\Service\StaffStats::fetch($path);
        if ($result['status'] === 404) {
            return $this->notFound();
        }
        if ($result['status'] !== 200) {
            return $this->error('Staff statistics are unavailable.', 503);
        }
        return $this->json($result['data']);
    }

    public function actionOverview(): \XF\Mvc\Reply\AbstractReply
    {
        return $this->proxy('/api/staff/moderation');
    }

    public function actionPlayer(): \XF\Mvc\Reply\AbstractReply
    {
        $path = \Storm\Forum\Service\StaffStats::playerPath($this->filter('player', 'str'));
        if ($path === null) {
            return $this->notFound();
        }
        return $this->proxy($path);
    }

    public function actionEvidence(): \XF\Mvc\Reply\AbstractReply
    {
        $path = \Storm\Forum\Service\StaffStats::evidencePath($this->filter('event', 'str'), $this->filter('chunk', 'str'));
        if ($path === null) {
            return $this->notFound();
        }
        return $this->proxy($path);
    }
}
