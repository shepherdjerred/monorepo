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

    public function actionViewer(): \XF\Mvc\Reply\View
    {
        $this->prepareStatsRequest();
        $user = \XF::visitor();
        return $this->json([
            'viewer' => $user->user_id ? ['id' => $user->user_id, 'username' => $user->username] : null,
            'canView' => $this->authorized(),
        ]);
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
